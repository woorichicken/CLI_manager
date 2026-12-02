import { spawn } from 'child_process'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import type { RemoteConnectionState, RemoteTarget, RemoteTmuxRef } from '../shared/remoteSession'
import { remoteSyncCommand } from './RemoteTranscripts'
import { REMOTE_TMUX_SOCKET, RemoteStateScanner, isValidRemoteHost, isValidRemoteSessionId, isValidTmuxName, nextRemoteState, remoteKillCommand, remoteLauncherScript, shQuote, sshConfigHosts } from '../shared/remoteSession'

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

export interface RemoteSessionsOptions {
    /** Folder for the launcher scripts. Defaults to `$CLIMANAGER_HOME/remote` (or ~/.climanager/remote). */
    dir?: string
    /** The ssh program. Tests point it at a fake one; the app uses `ssh` from PATH. */
    sshBinary?: string
    /** The person's ssh config, read for the host list. Defaults to ~/.ssh/config. */
    sshConfigPath?: string
    /** A remote session's connection changed (null: its terminal is gone). */
    onState?: (sessionId: string, state: RemoteConnectionState | null) => void
}

interface LiveRemote {
    state: RemoteConnectionState
    everConnected: boolean
    scanner: RemoteStateScanner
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
    private readonly onState?: (sessionId: string, state: RemoteConnectionState | null) => void
    /** Remote terminals started in this run, with the connection their own output reports. */
    private readonly live = new Map<string, LiveRemote>()

    constructor(options: RemoteSessionsOptions = {}) {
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
        const script = remoteLauncherScript(target, sessionId, this.ssh)
        writeFileSync(path, script, { mode: 0o700 })
        chmodSync(path, 0o700)
        this.setState(sessionId, { state: 'connecting', everConnected: false, scanner: new RemoteStateScanner() })
        return `exec /bin/sh ${shQuote(path)}`
    }

    /**
     * A remote terminal's live output (never a restored snapshot: the markers in old scrollback say
     * nothing about now). The launcher and the host's script print the state as it changes.
     */
    noteOutput(sessionId: string, data: string): void {
        const found = this.live.get(sessionId)
        if (!found) return
        let entry: LiveRemote = found
        // each marker moves on from the one before it in the same chunk (review: a connect then a drop
        // in one chunk was compared with the state before both, and ended as connected)
        for (const marker of entry.scanner.feed(data)) {
            const everConnected = entry.everConnected || marker === 'connected'
            const state = nextRemoteState(entry.state, marker, entry.everConnected)
            if (state === entry.state && everConnected === entry.everConnected) continue
            entry = { ...entry, state, everConnected }
            this.setState(sessionId, entry)
        }
    }

    /** The terminal is gone (its launcher ended, or it was closed): nothing to report any more. */
    noteExited(sessionId: string): void {
        if (!this.live.delete(sessionId)) return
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
        if (entry.state === 'waiting') return 'The connection to the host dropped; CLI Manager is reconnecting. The session keeps running there — try again once it is back.'
        if (entry.state === 'failing') return 'CLI Manager cannot reach the host (ssh fails to connect). Check the host in the terminal.'
        return 'The session is still connecting to its host.'
    }

    private setState(sessionId: string, entry: LiveRemote): void {
        const before = this.live.get(sessionId)?.state
        this.live.set(sessionId, entry)
        if (before !== entry.state) this.onState?.(sessionId, entry.state)
    }

    /**
     * The session was ended (sidebar, tab, the API, the phone, its workspace removed): stop its tmux
     * session on the host in the background, and drop the launcher. Never waits and never throws —
     * an unreachable host leaves the remote session running, which is what a drop would do anyway.
     */
    end(sessionId: string, target: RemoteTarget): void {
        rmSync(this.scriptPath(sessionId), { force: true })
        this.noteExited(sessionId)
        if (!isValidRemoteHost(target.host)) return
        // attached to the person's own tmux: theirs to keep, it only detaches
        const kill = remoteKillCommand(sessionId, target)
        if (kill === null) return
        try {
            const child = spawn(this.ssh, [
                '-o', 'BatchMode=yes',
                '-o', `ConnectTimeout=${KILL_CONNECT_TIMEOUT_SECONDS}`,
                target.host,
                kill
            ], { stdio: 'ignore', detached: true })
            child.on('error', (error) => console.warn('[remote] could not stop the session on', target.host, error.message))
            child.unref()
        } catch (error) {
            console.warn('[remote] could not stop the session on', target.host, error)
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
            const child = spawn(this.ssh, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, remoteSyncCommand(script)], { stdio: ['ignore', 'pipe', 'ignore'] })
            const timer = setTimeout(() => child.kill('SIGKILL'), LIST_TIMEOUT_MS)
            child.stdout.on('data', (chunk: Buffer) => { if (out.length < 256 * 1024) out += chunk.toString('utf8') })
            child.on('error', () => {
                clearTimeout(timer)
                resolve({ sessions: [], error: `Could not run ssh to ${host}` })
            })
            child.on('close', (code) => {
                clearTimeout(timer)
                const at = out.indexOf(`${sentinel}\n`)
                if (code !== 0 || at < 0) {
                    resolve({ sessions: [], error: `Could not reach ${host} (ssh ended with ${code ?? 'a signal'})` })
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

    private scriptPath(sessionId: string): string {
        return join(this.dir, `${sessionId.replace(/[^0-9a-zA-Z-]/g, '')}.sh`)
    }
}
