import { probeSshFailure } from './RemoteHostCheck'
import { groupSshArgs } from './group/groupFiles'
import { execFileSync, spawn } from 'child_process'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import type { RemoteConnectionInfo, RemoteConnectionState, RemoteTarget, RemoteTmuxRef, SshFailure } from '../shared/remoteSession'
import { remoteSyncCommand } from './RemoteTranscripts'
import type { PtyDaemonRemoteState } from './ptyDaemon/protocol'
import { REMOTE_KEEPALIVE_COUNT, REMOTE_KEEPALIVE_SECONDS, REMOTE_TMUX_SOCKET, RemoteStateScanner, SSH_FAILURE_MESSAGE, isValidRemoteHost, isValidRemoteSessionId, isValidTmuxName, nextRemoteState, remoteHostLabel, remoteKillCommand, remoteLauncherScript, shQuote, sshConfigHosts } from '../shared/remoteSession'

/** One tmux session running on a host, offered to attach to (New session › Where › a host, ④). */
export interface RemoteTmuxSession extends RemoteTmuxRef {
    /** clients attached to it right now (someone at the host, another Mac) */
    attached: number
    /** when it was made, epoch seconds */
    created: number
}

/** How long the list of a host's tmux sessions may take (the New session dialog waits for it). */
const LIST_TIMEOUT_MS = 12_000

/** How long the kill on a session's end may take before ssh gives up (it runs in the background). */
const KILL_CONNECT_TIMEOUT_SECONDS = 5

/** One ended connection per session within this window: a wake brings resume, unlock and `online` together. */
const RETRY_NOW_COOLDOWN_MS = 5_000

/** How long an ended stale ssh has to show it (the launcher's next marker) before the state goes back to up. */
const STALE_KILL_CONFIRM_MS = 3_000

/**
 * A sleep longer than ssh's keepalive window: its connection is gone though ssh has not noticed yet — it
 * would sit on it until the keepalive ran out (15 s × 3). Shorter sleeps leave a live connection alone.
 */
export const STALE_AFTER_SLEEP_MS = REMOTE_KEEPALIVE_SECONDS * REMOTE_KEEPALIVE_COUNT * 1000

/**
 * Why main asks a launcher to retry now. `wake`: the Mac woke or the network came back — a launcher
 * waiting between tries goes now. `stale`: it slept past the keepalive window — a connection that still
 * reads as up is dropped too (Orca, Paseo do the same; measured 2026-12-02).
 */
export type RemoteRetryReason = 'wake' | 'stale' | 'person'

export interface RemoteSessionsOptions {
    /** Folder for the launcher scripts. Defaults to `$CLIMANAGER_HOME/remote` (or ~/.climanager/remote). */
    dir?: string
    /** The ssh program. Tests point it at a fake one; the app uses `ssh` from PATH. */
    sshBinary?: string
    /** Stored ssh destination, also available for launchers adopted from the daemon. */
    hostOf?: (sessionId: string) => string | undefined
    /** The person's ssh config, read for the host list. Defaults to ~/.ssh/config. */
    sshConfigPath?: string
    /** A remote session's connection changed, or its next try (null: its terminal is gone). */
    onState?: (sessionId: string, info: RemoteConnectionInfo | null) => void
}

const PROBE_INTERVAL_MS = 30_000

interface HostProbe {
    host: string
    sessions: Set<string>
    nextAt: number
    failure?: SshFailure
    running?: AbortController
    timer?: NodeJS.Timeout
}

interface LiveRemote {
    state: RemoteConnectionState
    everConnected: boolean
    scanner: RemoteStateScanner
    /** when it entered this state (a retry while waiting keeps it: the wait goes on) */
    since: number
    /** when the launcher tries again, from its `waiting:<s>` marker */
    retryAt?: number
    failure?: SshFailure
    probe?: HostProbe
    ignoreProbe?: AbortController
    /** the last time main ended this connection (stale after a sleep) */
    retryAskedAt?: number
    /** when the last marker came (cleared when main ends a connection — a marker after it shows the end took) */
    markerAt?: number
    /** a reconnect found the host's session gone and started it anew */
    restartedAt?: number
    /** when its output was last read here: once the daemon has read a marker to its end after that, a start the scanner still holds is over */
    readAt?: number
    /**
     * The launcher is in its wait between tries (its last marker was `waiting:<s>`, no `connecting` since) — the
     * only time a retry-now flag may be left for it: one left during a try would outlive a connection that then
     * succeeds and turn its normal end into a reconnect (review)
     */
    sleeping?: boolean
    /** In the host's terminal daemon (decision 0024): the pipe reports the connection, and there is no launcher to retry. */
    daemon?: true
}

/**
 * Remote sessions on the main side (decision 0018): the launcher script each terminal runs, the
 * remote tmux session stopped when a session is ended on purpose, and the host list for the picker.
 * A dropped connection or the app quitting stops nothing on the host — that is the point of tmux.
 */
export class RemoteSessions {
    private readonly dir: string
    private readonly ssh: string
    private readonly sshConfigPath: string
    private readonly onState?: (sessionId: string, info: RemoteConnectionInfo | null) => void
    /** Remote terminals started in this run, with the connection their own output reports. */
    private readonly live = new Map<string, LiveRemote>()

    private readonly hostOf?: RemoteSessionsOptions['hostOf']
    private readonly probes = new Map<string, HostProbe>()
    private stopped = false

    constructor(options: RemoteSessionsOptions = {}) {
        this.hostOf = options.hostOf
        this.dir = options.dir ?? join(process.env.CLIMANAGER_HOME ?? join(homedir(), '.climanager'), 'remote')
        this.ssh = options.sshBinary ?? 'ssh'
        this.sshConfigPath = options.sshConfigPath ?? join(homedir(), '.ssh', 'config')
        this.onState = options.onState
    }

    /**
     * Writes the session's launcher (0700 folder, 0700 file) and returns the line to type into its
     * fresh shell. `exec` replaces that shell, so when the launcher ends the terminal ends with it.
     */
    launchCommand(sessionId: string, target: RemoteTarget): string {
        // The target was checked when it was stored, but config.json can be edited by hand.
        if (!isValidRemoteHost(target.host)) throw new Error('Not a valid ssh host')
        if (!isValidRemoteSessionId(sessionId)) throw new Error('Not a valid session id')
        mkdirSync(this.dir, { recursive: true, mode: 0o700 })
        chmodSync(this.dir, 0o700)
        const path = this.scriptPath(sessionId)
        const script = remoteLauncherScript(target, sessionId, this.ssh, groupSshArgs(target.host))
        writeFileSync(path, script, { mode: 0o700 })
        chmodSync(path, 0o700)
        this.setState(sessionId, { state: 'connecting', everConnected: false, scanner: new RemoteStateScanner(), since: Date.now() })
        return `exec /bin/sh ${shQuote(path)}`
    }

    /**
     * A remote terminal's live output (never a restored snapshot: the markers in old scrollback say
     * nothing about now). The launcher and the host's script print the state as it changes. True when the host
     * starts the session's command now instead of reattaching to where it already runs.
     */
    noteOutput(sessionId: string, data: string): boolean {
        const found = this.live.get(sessionId)
        if (!found) return false
        found.readAt = Date.now()
        let fresh = false
        let entry: LiveRemote = found
        // each marker moves on from the one before it in the same chunk (review: a connect then a drop
        // in one chunk was compared with the state before both, and ended as connected)
        for (const marker of entry.scanner.feedMarkers(data)) {
            if (marker.state === 'fresh') {
                fresh = true
                // the first start is fresh too (its `fresh` comes before its first `connected`); after a connection
                // held in this run it means the host lost the session
                if (entry.everConnected) {
                    entry = { ...entry, restartedAt: Date.now() }
                    this.setState(sessionId, entry, true)
                }
                continue
            }
            const everConnected = entry.everConnected || marker.state === 'connected'
            const state = nextRemoteState(entry.state, marker.state, entry.everConnected)
            const retryAt = state === 'connected' ? undefined : marker.retryIn !== undefined ? Date.now() + marker.retryIn * 1000 : entry.retryAt
            const sleeping = marker.state === 'waiting' ? (marker.retryIn ?? 0) > 0 : false
            if (marker.state === 'connected') rmSync(this.retryFlag(sessionId), { force: true })
            if (state === entry.state && everConnected === entry.everConnected && retryAt === entry.retryAt && sleeping === Boolean(entry.sleeping)) {
                entry = { ...entry, markerAt: Date.now() }
                this.live.set(sessionId, entry)
                continue
            }
            entry = { ...entry, state, everConnected, retryAt, sleeping, markerAt: Date.now(), since: state === entry.state ? entry.since : Date.now() }
            this.setState(sessionId, entry)
        }
        return fresh
    }

    /**
     * A remote terminal the terminal daemon kept across an app restart (decision 0023): its launcher is not run again, so
     * the markers it printed went to the app before. The daemon keeps the last one (`held`); from a daemon that does not,
     * the state is read from what runs: ssh — by the pid the launcher
     * wrote for it (`$0.ssh`, removed before each try) — still under the launcher means connected (or, for a moment,
     * connecting: its next marker corrects it); none means the launcher waits between tries. From then on its live
     * output reports changes as for a terminal started in this run (QA-07). Attached again within one run, `held` is newer
     * than what was read here: the markers in between went by unseen.
     */
    adopt(sessionId: string, launcherPid: number | undefined, held?: PtyDaemonRemoteState | null, processes?: () => string): void {
        const before = this.live.get(sessionId)
        if ((before && !held) || !isValidRemoteSessionId(sessionId)) return
        if (held) {
            // The daemon kept the launcher's last marker (QA-07, Orca daemon-create-or-attach-result.ts).
            const state = nextRemoteState(before?.state, held.state, held.everConnected)
            const retryAt = held.state === 'waiting' && held.retryIn !== undefined ? held.at + held.retryIn * 1000 : undefined
            this.setState(sessionId, {
                ...(state === 'failing' ? { probe: before?.probe, ignoreProbe: before?.ignoreProbe, failure: before?.failure } : {}),
                ...(before ? { restartedAt: before.restartedAt, readAt: before.readAt } : {}),
                state,
                everConnected: held.everConnected,
                scanner: before && held.at <= (before.readAt ?? held.at) ? before.scanner : new RemoteStateScanner(),
                since: before?.state === state ? before.since : held.at,
                markerAt: held.at,
                ...(retryAt !== undefined ? { retryAt } : {}),
                ...(held.state === 'waiting' ? { sleeping: (held.retryIn ?? 0) > 0 } : {})
            })
            return
        }
        // An older daemon does not keep it: read what runs.
        let connected = false
        try {
            const sshPid = Number(readFileSync(this.sshPidFile(sessionId), 'utf8').trim())
            connected = launcherPid !== undefined && sshTreeOf(launcherPid, sshPid, processes ? processes() : listProcesses()).length > 0
        } catch {
            connected = false
        }
        const now = Date.now()
        this.setState(sessionId, {
            state: connected ? 'connected' : 'waiting',
            everConnected: connected,
            scanner: new RemoteStateScanner(),
            since: now,
            ...(connected ? {} : { sleeping: true })
        })
    }

    /** A session in the host's terminal daemon (decision 0024): its client's pipe came up or dropped (it reconnects itself). */
    noteDaemonConnection(sessionId: string, connected: boolean): void {
        if (!isValidRemoteSessionId(sessionId)) return
        const before = this.live.get(sessionId)
        const state: RemoteConnectionState = connected ? 'connected' : before?.everConnected ? 'waiting' : 'failing'
        if (before?.state === state) return
        this.setState(sessionId, {
            state,
            everConnected: connected || Boolean(before?.everConnected),
            scanner: before?.scanner ?? new RemoteStateScanner(),
            since: Date.now(),
            daemon: true
        })
    }

    /** The terminal is gone (its launcher ended, or it was closed): nothing to report any more. */
    noteExited(sessionId: string): void {
        const entry = this.live.get(sessionId)
        if (!entry) return
        if (entry.probe) this.leaveProbe(sessionId, entry.probe)
        this.live.delete(sessionId)
        this.onState?.(sessionId, null)
    }

    /** How the connection of a remote terminal stands; undefined for one not started in this run. */
    state(sessionId: string): RemoteConnectionState | undefined {
        return this.live.get(sessionId)?.state
    }

    /** Every remote terminal's connection, for a window that opens after they started. */
    states(): Record<string, RemoteConnectionState> {
        return Object.fromEntries([...this.live].map(([id, entry]) => [id, entry.state]))
    }

    /** The same with since/next try, for the windows. */
    infos(): Record<string, RemoteConnectionInfo> {
        return Object.fromEntries([...this.live].map(([id, entry]) => [id, infoOf(entry)]))
    }

    /**
     * Retry now instead of waiting out the launcher's ladder (wake, network back, the person's Retry now).
     * `pid`: the terminal's process — the launcher, which replaced the shell (`exec /bin/sh …`).
     *  - waiting / failing, while the launcher waits between tries: the flag file ends the wait within a second.
     *    During a try it is left alone — it is already trying (and may sit at a password prompt).
     *  - connected, `stale` only: the state goes to waiting first — nothing may be typed into the launcher
     *    while ssh is being ended — then the flag, then ssh and what it started get SIGINT, found and signalled
     *    in one synchronous step. ssh exits 255 (or 130 if it was still connecting) — the launcher reconnects on
     *    both, and the flag ends its wait at once. Ending a newer ssh by a race costs one more reconnect, never
     *    the terminal: the flag never decides whether to reconnect (reviews). No marker within 3 s: the state goes
     *    back to up. A connection after a short sleep is left alone.
     *  - connecting: left alone — it may be a password or host key prompt.
     * Returns whether it asked.
     */
    retryNow(sessionId: string, pid: number | undefined, reason: RemoteRetryReason, processes?: () => string): boolean {
        const entry = this.live.get(sessionId)
        if (!entry || entry.state === 'connecting' || entry.daemon) return false
        if (entry.state === 'connected' && reason !== 'stale') return false
        if (entry.state !== 'connected' && !entry.sleeping) return false
        const now = Date.now()
        const flag = this.retryFlag(sessionId)
        if (entry.state !== 'connected') {
            // ends a wait: harmless to ask twice, so no cooldown (an `online` right after a wake must still go through)
            try {
                writeFileSync(flag, '', { mode: 0o600 })
            } catch {
                return false
            }
            const next = { ...entry, retryAt: now }
            if (reason === 'person') {
                next.failure = undefined
                next.ignoreProbe = entry.probe?.running
            }
            this.setState(sessionId, next)
            return true
        }
        // ending a connection: once per session in the cooldown (resume, unlock and `online` arrive together)
        if (entry.retryAskedAt !== undefined && now - entry.retryAskedAt < RETRY_NOW_COOLDOWN_MS) return false
        if (pid === undefined) return false
        // ssh (by the pid the launcher wrote for it) and what it started (a ProxyCommand; the test host's fake remote
        // side) — never the launcher or another job under it. Read and signalled in one synchronous step; one `ps`
        // shared by every session of a wake (`processes`).
        let children: number[] = []
        try {
            const sshPid = Number(readFileSync(this.sshPidFile(sessionId), 'utf8').trim())
            children = sshTreeOf(pid, sshPid, processes ? processes() : listProcesses())
        } catch {
            children = []
        }
        if (children.length === 0) return false
        try {
            writeFileSync(flag, '', { mode: 0o600 })
        } catch {
            // no flag: the launcher still reconnects on ssh's exit, after its first step
        }
        const before = entry
        this.setState(sessionId, { ...entry, state: 'waiting', since: now, retryAt: now, retryAskedAt: now, sleeping: false, markerAt: undefined })
        for (const child of children) {
            try {
                // SIGINT: ssh ends with 255 (connected) or 130 (still connecting) — the launcher reconnects on both,
                // and /bin/sh prints nothing (SIGTERM made it print «Terminated» with the whole command)
                process.kill(child, 'SIGINT')
            } catch {
                // already gone
            }
        }
        // nothing came of it (an ssh that ignores SIGINT, …): no marker since — it was never down, show it as up
        setTimeout(() => {
            const now2 = this.live.get(sessionId)
            if (now2 && now2.state === 'waiting' && now2.retryAskedAt === now && now2.markerAt === undefined) {
                this.setState(sessionId, { ...now2, state: before.state, since: before.since, retryAt: undefined })
            }
        }, STALE_KILL_CONFIRM_MS)
        return true
    }

    /**
     * Why text must not be typed into this session now, or null. Input meant for the host must never
     * run on this Mac: while the connection is not up, what the launcher's shell or its sleep would
     * read is this Mac's (the 0.5 s before a relaunch, a wait, a host that never answered).
     */
    inputRefusal(sessionId: string, stored = false): string | null {
        const entry = this.live.get(sessionId)
        // `stored`: the session is a remote one in the store. Before its launcher runs (the first half
        // second of a new terminal) or when writing it failed, the terminal is a plain shell on this Mac.
        if (!entry) return stored ? 'The session is still connecting to its host.' : null
        if (entry.state === 'connected') return null
        if (entry.failure) return SSH_FAILURE_MESSAGE[entry.failure]
        if (entry.state === 'waiting') return 'The connection to the host dropped; CLI Manager is reconnecting. The session keeps running there — try again once it is back.'
        if (entry.state === 'failing') return 'CLI Manager cannot reach the host (ssh fails to connect). Check the host in the terminal.'
        return 'The session is still connecting to its host.'
    }

    /** At will-quit, end detached diagnostics before the app loses their timeout timers. */
    stop(): void {
        this.stopped = true
        for (const probe of this.probes.values()) {
            clearTimeout(probe.timer)
            probe.running?.abort()
        }
        this.probes.clear()
    }

    /** One check per destination, even when ssh is still at a prompt and prints no more markers. */
    private joinProbe(sessionId: string, entry: LiveRemote): void {
        const host = this.hostOf?.(sessionId)
        if (!host) return
        // Keep the cooldown through a short gap without keeping a timer for an idle host.
        const now = Date.now()
        for (const [key, probe] of this.probes) {
            if (!probe.sessions.size && probe.nextAt <= now) this.probes.delete(key)
        }
        const probe: HostProbe = this.probes.get(host) ?? { host, sessions: new Set(), nextAt: 0 }
        this.probes.set(host, probe)
        probe.sessions.add(sessionId)
        entry.probe = probe
        entry.failure = probe.failure
        this.refreshProbe(probe)
    }

    private refreshProbe(probe: HostProbe): void {
        if (!probe.sessions.size || probe.running || probe.timer) return
        const delay = probe.nextAt - Date.now()
        if (delay > 0) {
            probe.timer = setTimeout(() => {
                probe.timer = undefined
                this.refreshProbe(probe)
            }, delay)
            probe.timer.unref()
            return
        }
        const run = new AbortController()
        probe.running = run
        void probeSshFailure(probe.host, this.ssh, run.signal).catch(() => undefined).then((failure) => {
            if (run.signal.aborted) return
            probe.running = undefined
            probe.nextAt = Date.now() + PROBE_INTERVAL_MS
            probe.failure = failure
            for (const id of probe.sessions) {
                const current = this.live.get(id)
                if (current?.probe !== probe) continue
                this.setState(id, { ...current, failure: current.ignoreProbe === run ? undefined : failure, ignoreProbe: undefined })
            }
            this.refreshProbe(probe)
        })
    }

    private leaveProbe(sessionId: string, probe: HostProbe): void {
        probe.sessions.delete(sessionId)
        if (probe.sessions.size) return
        clearTimeout(probe.timer)
        probe.timer = undefined
        probe.failure = undefined
        probe.running?.abort()
        if (probe.running || probe.nextAt <= Date.now()) this.probes.delete(probe.host)
    }

    private setState(sessionId: string, entry: LiveRemote, announce = false): void {
        const before = this.live.get(sessionId)
        if (entry.state === 'failing' && !entry.daemon) {
            if (!this.stopped && !entry.probe) this.joinProbe(sessionId, entry)
        } else if (before?.probe) {
            this.leaveProbe(sessionId, before.probe)
            entry.probe = undefined
            entry.ignoreProbe = undefined
            entry.failure = undefined
        }
        this.live.set(sessionId, entry)
        if (announce || before?.state !== entry.state || before.retryAt !== entry.retryAt || before.failure !== entry.failure || before.since !== entry.since) this.onState?.(sessionId, infoOf(entry))
    }

    /**
     * The session was ended (sidebar, tab, the API, the phone, its workspace removed): stop its tmux
     * session on the host in the background, and drop the launcher. Never waits and never throws —
     * an unreachable host leaves the remote session running, which is what a drop would do anyway.
     * Settles when that ssh is over.
     */
    end(sessionId: string, target: RemoteTarget, options: { runsOn?: boolean } = {}): Promise<void> {
        rmSync(this.scriptPath(sessionId), { force: true })
        rmSync(this.retryFlag(sessionId), { force: true })
        rmSync(this.sshPidFile(sessionId), { force: true })
        this.noteExited(sessionId)
        // it leaves this Mac's list only
        if (options.runsOn || !isValidRemoteHost(target.host)) return Promise.resolve()
        // attached to the person's own tmux: theirs to keep, it only detaches
        const kill = remoteKillCommand(sessionId, target)
        if (kill === null) return Promise.resolve()
        try {
            const child = spawn(this.ssh, [
                ...groupSshArgs(target.host),
                '-o', 'BatchMode=yes',
                '-o', `ConnectTimeout=${KILL_CONNECT_TIMEOUT_SECONDS}`,
                target.host,
                kill
            ], { stdio: 'ignore', detached: true })
            child.on('error', (error) => console.warn('[remote] could not stop the session on', target.host, error.message))
            child.unref()
            return new Promise((resolve) => {
                child.once('error', () => resolve())
                child.once('close', () => resolve())
            })
        } catch (error) {
            console.warn('[remote] could not stop the session on', target.host, error)
            return Promise.resolve()
        }
    }

    /**
     * The tmux sessions running on a host — ours (left by another Mac, or by a reset) and the person's own
     * — minus those a stored session already shows (`held`): two windows on one tmux session fight over
     * its size. Names that are not plain words are left out: they go into a script later.
     */
    listTmuxSessions(host: string, held: RemoteTmuxRef[]): Promise<{ sessions: RemoteTmuxSession[]; error?: string }> {
        if (!isValidRemoteHost(host)) return Promise.resolve({ sessions: [], error: 'Not a valid ssh host' })
        const sentinel = `__CLIM_TMUX_${Math.random().toString(36).slice(2)}__`
        const format = "'#{session_name}\t#{session_attached}\t#{session_created}'"
        const script = [
            `printf '%s\n' '${sentinel}'`,
            `tmux -L ${REMOTE_TMUX_SOCKET} ls -F ${format} 2>/dev/null | sed 's/^/climanager\t/'`,
            `tmux ls -F ${format} 2>/dev/null | sed 's/^/default\t/'`,
            'exit 0'
        ].join('\n')
        return new Promise((resolve) => {
            let out = ''
            const child = spawn(this.ssh, [...groupSshArgs(host), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, remoteSyncCommand(script)], { stdio: ['ignore', 'pipe', 'ignore'] })
            const timer = setTimeout(() => child.kill('SIGKILL'), LIST_TIMEOUT_MS)
            child.stdout.on('data', (chunk: Buffer) => { if (out.length < 256 * 1024) out += chunk.toString('utf8') })
            child.on('error', () => {
                clearTimeout(timer)
                resolve({ sessions: [], error: `Could not run ssh to ${remoteHostLabel(host)}` })
            })
            child.on('close', (code) => {
                clearTimeout(timer)
                const at = out.indexOf(`${sentinel}\n`)
                if (code !== 0 || at < 0) {
                    resolve({ sessions: [], error: `Could not reach ${remoteHostLabel(host)} (ssh ended with ${code ?? 'a signal'})` })
                    return
                }
                const sessions: RemoteTmuxSession[] = []
                for (const line of out.slice(at + sentinel.length + 1).split('\n')) {
                    const [socket, name, attached, created] = line.split('\t')
                    if ((socket !== 'climanager' && socket !== 'default') || !isValidTmuxName(name)) continue
                    if (held.some((ref) => ref.socket === socket && ref.name === name)) continue
                    sessions.push({ socket, name, attached: Number(attached) || 0, created: Number(created) || 0 })
                }
                resolve({ sessions })
            })
        })
    }

    /** Host aliases from the person's ssh config, for the New session picker. Empty when there is none. */
    hosts(): string[] {
        try {
            return sshConfigHosts(readFileSync(this.sshConfigPath, 'utf8'))
        } catch {
            return []
        }
    }

    private retryFlag(sessionId: string): string {
        return `${this.scriptPath(sessionId)}.retry`
    }

    /** The pid of the launcher's running ssh, which it writes before each try (`$0.ssh`). */
    private sshPidFile(sessionId: string): string {
        return `${this.scriptPath(sessionId)}.ssh`
    }

    private scriptPath(sessionId: string): string {
        return join(this.dir, `${sessionId.replace(/[^0-9a-zA-Z-]/g, '')}.sh`)
    }
}

function infoOf(entry: LiveRemote): RemoteConnectionInfo {
    return {
        state: entry.state,
        since: entry.since,
        ...(entry.failure ? { failure: entry.failure } : {}),
        ...(entry.retryAt !== undefined ? { retryAt: entry.retryAt } : {}),
        ...(entry.restartedAt !== undefined ? { restartedAt: entry.restartedAt } : {})
    }
}

/**
 * The launcher's ssh and everything under it, from `ps -A -o pid=,ppid=`. `sshPid` is what the launcher
 * wrote for its current try; it counts only while it is still the launcher's child — a pid left from an
 * ended try, now someone else's, gives nothing. Never the launcher, never another child of it (review: a
 * job the login shell started before `exec /bin/sh` stays a child of the same pid).
 */
export function sshTreeOf(launcherPid: number, sshPid: number, psOutput: string): number[] {
    if (!Number.isInteger(sshPid) || sshPid <= 1) return []
    const children = new Map<number, number[]>()
    let sshParent: number | undefined
    for (const line of psOutput.split('\n')) {
        const [child, parent] = line.trim().split(/\s+/).map(Number)
        if (!Number.isInteger(child) || !Number.isInteger(parent)) continue
        children.set(parent, [...(children.get(parent) ?? []), child])
        if (child === sshPid) sshParent = parent
    }
    if (sshParent !== launcherPid) return []
    const found: number[] = []
    const queue = [sshPid]
    while (queue.length > 0) {
        const next = queue.shift()!
        if (found.includes(next)) continue
        found.push(next)
        queue.push(...(children.get(next) ?? []))
    }
    return found
}

/** Every process with its parent, for `sshTreeOf` — once per wake. */
export function listProcesses(): string {
    return execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 5_000, maxBuffer: 16 * 1024 * 1024 })
}
