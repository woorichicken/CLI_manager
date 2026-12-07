import { execFile } from 'child_process'
import { existsSync, readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import {
    HOST_SESSIONS_DIR, HOST_SESSIONS_FOLDER_NAME, HOST_SESSIONS_POLL_MS, HOST_TMUX_LIST_FORMAT,
    type HostSessionLabel, type HostSessionsSettings, type HostTmuxRef,
    adoptedSessionName, hostAttachCommand, parseHostSessionLabel, parseHostTmuxList, planHostSessions, readHostSessionsSettings
} from '../shared/hostSessions'
import { REMOTE_TMUX_SOCKET, isValidTmuxName, remoteTmuxSessionFor } from '../shared/remoteSession'
import type { TerminalSession, Workspace } from '../shared/types'

/** Where tmux usually is on a Mac; a GUI app's PATH has none of the Homebrew ones. */
const TMUX_CANDIDATES = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux']

const LIST_TIMEOUT_MS = 5_000
const MAX_LABEL_BYTES = 16 * 1024

export interface HostSessionsDeps {
    store: { get(key: string): unknown; set(key: string, value: unknown): void }
    /** the folder labels are in: `${CLIMANAGER_HOME:-~/.climanager}/host-sessions` */
    labelsDir: string
    /** a path, home included, that holds the session — the Home workspace */
    homePath: string
    open(input: { path: string; command: string; name: string; sessionFolder: string; hostTmux: HostTmuxRef }): Promise<void>
    close(sessionId: string): void
    /** tmux to run; tests give one on a private socket folder */
    tmuxBinary?: string
    pollMs?: number
}

/**
 * Settings › Remote hosts «Sessions other Macs started here» (decision 0024). While on, this app adopts the tmux sessions
 * another Mac's remote launcher (0018) left on this Mac's `climanager` socket, as local sessions attached with
 * `ignore-size` — so this Mac's phone server and Control API reach them when that Mac is off. It only closes what it
 * adopted, and never kills a tmux session.
 */
export class HostSessions {
    private timer: ReturnType<typeof setInterval> | null = null
    private ticking = false
    private readonly dropping = new Set<string>()
    private tmux: string | null | undefined

    constructor(private readonly deps: HostSessionsDeps) {}

    settings(): HostSessionsSettings {
        return readHostSessionsSettings(this.deps.store.get('hostSessions'))
    }

    /** Turns the switch on or off; on looks once at once, then every 10 s. */
    setEnabled(enabled: boolean): HostSessionsSettings {
        const next = { ...this.settings(), enabled }
        this.deps.store.set('hostSessions', next)
        this.apply()
        return next
    }

    /** Starts or stops the look-around to match the stored switch (at startup and after a change). */
    apply(): void {
        const { enabled } = this.settings()
        if (enabled && !this.timer) {
            this.timer = setInterval(() => void this.tick(), this.deps.pollMs ?? HOST_SESSIONS_POLL_MS)
            void this.tick()
        } else if (!enabled && this.timer) {
            clearInterval(this.timer)
            this.timer = null
        }
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
    }

    /**
     * A session is being ended (every way passes `onSessionForgotten`). One this app adopted that it is not closing
     * itself was ended by a person: remember its tmux name so it is not adopted again while that tmux session runs.
     */
    noteForgotten(session: TerminalSession | undefined): void {
        if (!session?.hostTmux || this.dropping.has(session.id)) return
        const current = this.settings()
        if (current.dismissed.includes(session.hostTmux.name)) return
        this.deps.store.set('hostSessions', { ...current, dismissed: [...current.dismissed, session.hostTmux.name] })
    }

    /** One look: adopt what is new, close what is gone, forget dismissals whose tmux session ended. */
    async tick(): Promise<void> {
        if (this.ticking || !this.settings().enabled) return
        this.ticking = true
        try {
            const listed = await this.listTmux()
            if (listed === null) return
            const sessions = this.sessions()
            const adopted = new Map<string, string>()
            const own = new Set<string>()
            for (const session of sessions) {
                if (session.hostTmux) adopted.set(session.id, session.hostTmux.name)
                if (session.remote) {
                    const ref = remoteTmuxSessionFor(session.remote, session.id)
                    if (ref.socket === REMOTE_TMUX_SOCKET) own.add(ref.name)
                }
            }
            const settings = this.settings()
            const plan = planHostSessions({ live: listed, labels: this.readLabels(), adopted, dismissed: settings.dismissed, own })
            if (plan.forget.length) {
                this.deps.store.set('hostSessions', { ...settings, dismissed: settings.dismissed.filter((name) => !plan.forget.includes(name)) })
            }
            for (const id of plan.drop) {
                this.dropping.add(id)
                try {
                    this.deps.close(id)
                } catch (error) {
                    console.warn('[host-sessions] could not close', id, error)
                } finally {
                    this.dropping.delete(id)
                }
            }
            for (const { name, label } of plan.adopt) {
                if (!this.settings().enabled) break
                await this.adopt(name, label)
            }
        } catch (error) {
            console.warn('[host-sessions] look-around failed:', error)
        } finally {
            this.ticking = false
        }
    }

    private async adopt(name: string, label: HostSessionLabel | null): Promise<void> {
        try {
            await this.deps.open({
                path: this.deps.homePath,
                command: hostAttachCommand(name, this.tmuxPath() ?? 'tmux'),
                name: adoptedSessionName(name, label),
                sessionFolder: HOST_SESSIONS_FOLDER_NAME,
                hostTmux: { name, ...(label ? { from: label.from } : {}) }
            })
        } catch (error) {
            console.warn('[host-sessions] could not adopt', name, error)
        }
    }

    private sessions(): TerminalSession[] {
        const workspaces = this.deps.store.get('workspaces')
        return Array.isArray(workspaces) ? (workspaces as Workspace[]).flatMap((workspace) => workspace.sessions ?? []) : []
    }

    private tmuxPath(): string | null {
        if (this.tmux !== undefined) return this.tmux
        if (this.deps.tmuxBinary) return (this.tmux = this.deps.tmuxBinary)
        this.tmux = TMUX_CANDIDATES.find((candidate) => existsSync(candidate)) ?? null
        return this.tmux
    }

    /**
     * Our tmux sessions on this Mac, or null when that cannot be told (no tmux, or it failed): then nothing is
     * closed. No tmux server running is a real answer — no sessions.
     */
    private listTmux(): Promise<ReturnType<typeof parseHostTmuxList> | null> {
        const tmux = this.tmuxPath()
        if (!tmux) return Promise.resolve(null)
        return new Promise((resolve) => {
            execFile(tmux, ['-L', REMOTE_TMUX_SOCKET, 'ls', '-F', HOST_TMUX_LIST_FORMAT], { timeout: LIST_TIMEOUT_MS }, (error, stdout, stderr) => {
                if (!error) return resolve(parseHostTmuxList(String(stdout)))
                const said = String(stderr)
                if (/no server running|error connecting to|No such file or directory/i.test(said)) return resolve([])
                resolve(null)
            })
        })
    }

    private readLabels(): Map<string, HostSessionLabel> {
        const labels = new Map<string, HostSessionLabel>()
        let files: string[]
        try {
            files = readdirSync(this.deps.labelsDir)
        } catch {
            return labels
        }
        for (const file of files) {
            const name = file.replace(/\.json$/, '')
            if (name === file || !isValidTmuxName(name)) continue
            try {
                const text = readFileSync(join(this.deps.labelsDir, file), 'utf8')
                if (text.length > MAX_LABEL_BYTES) continue
                const label = parseHostSessionLabel(text)
                if (label) labels.set(name, label)
            } catch {
                // a half-written or unreadable label: shown by its tmux name this time
            }
        }
        return labels
    }
}

export function hostSessionsLabelsDir(climanagerHome: string): string {
    return join(climanagerHome, HOST_SESSIONS_DIR)
}
