import { execFile } from 'child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import path from 'path'
import { classifyAgentProcess, PS_ENV } from './CodexSessionLocator'

/**
 * Keeps each terminal's remembered Claude conversation id in step with the
 * conversation actually running there.
 *
 * The app learns the id once, when it injects `--session-id` at start. Inside
 * Claude the conversation can change after that — `/resume` switches to another
 * one under a new id (measured on 2.1.296: the injected id never got a
 * transcript, the new one did). A restart then resumes nothing: startup drops
 * the id because its transcript does not exist, and a template session runs
 * its start command again as a fresh conversation.
 *
 * Claude Code writes `<config>/sessions/<pid>.json` for every running process,
 * with the conversation it is on. That file is read here; hooks are not
 * required, so it works for users who never installed them.
 */

/** Cheap enough to run often: a directory listing and a stat per file. */
const DEFAULT_INTERVAL_MS = 10_000
const COMMAND_LIMIT = { timeout: 10_000, killSignal: 'SIGKILL' } as const

/**
 * Claude started from the terminal's shell is its child or grandchild (a
 * wrapper script). Deeper ones are Claude processes started by Claude — a
 * subagent, a tool running `claude` — and are not the session's conversation.
 */
const MAX_DEPTH = 3

interface RegistryEntry {
    pid: number
    sessionId: string
    /** Distinguishes a reused pid from the process the cache saw before. */
    startedAt: number
}

interface Placement {
    terminalId: string
    depth: number
    argv: string
}

/** The Claude a conversation was found in. */
export interface FoundClaude {
    /** 0: not known. */
    startedAt: number
    /** As `ps` prints it, without quotes. A Claude run by Node shows only `claude`: it renames itself. */
    argv: string
    /** The last conversation told of in this terminal was in this process too: it was changed inside Claude. */
    sameProcess: boolean
}

/** What a session has saved of its agent conversation (config.json). */
export interface StoredLink {
    cliToolName?: string
    cliSessionId?: string
}

export interface ClaudeSessionSyncDeps {
    /** Where Claude Code keeps its state (CLAUDE_CONFIG_DIR or ~/.claude). */
    configDir: () => string
    /** Pid of each terminal's shell → terminal id. */
    ptyPids: () => Map<number, string>
    /** The conversation running in `terminalId` is `sessionId`. Called only on change. */
    onConversation: (terminalId: string, sessionId: string, found: FoundClaude) => void
    /**
     * The link each terminal's session has saved (`cliToolName` · `cliSessionId`), read at most once a pass.
     * The same conversation found again is told again when the saved link no longer names it and either the link
     * is empty (cleared when an agent exited) or another process holds it now — so another tool or a cleared
     * link in between does not hide the way back (rel-1390). Still the same process under a link another tool
     * took: not told again, or two tools alive in one terminal (one suspended) would take the link from each
     * other every pass. Without it, or for a terminal it does not list, the last report alone decides.
     */
    storedLinks?: () => ReadonlyMap<string, StoredLink>
    /** The process table by pid; `ps` when absent. */
    processes?: () => Promise<Map<number, ProcessRow>>
    intervalMs?: number
}

export interface ProcessRow {
    ppid: number
    argv: string
}

export class ClaudeSessionSync {
    private timer: NodeJS.Timeout | null = null
    private running = false
    /** file name → mtime of the last read, so unchanged files are not parsed again. */
    private readonly seen = new Map<string, number>()
    private readonly entries = new Map<string, RegistryEntry>()
    /** `${pid}:${startedAt}` → where that process sits, or null when not under any terminal. */
    private readonly placements = new Map<string, Placement | null>()
    /** Last id reported per terminal, so a steady state reports nothing. */
    private readonly reported = new Map<string, string>()
    /** the process (`pid:startedAt`) each last report came from */
    private readonly reportedFrom = new Map<string, string>()
    /** the one Claude each terminal had at the last pass */
    private inTerminals = new Map<string, RegistryEntry>()

    constructor(private readonly deps: ClaudeSessionSyncDeps) {}

    start(): void {
        if (this.timer) return
        this.timer = setInterval(() => void this.tick(), this.deps.intervalMs ?? DEFAULT_INTERVAL_MS)
        this.timer.unref?.()
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
    }

    /** A manual link must not suppress the next registry correction. */
    forget(terminalId: string): void {
        this.reported.delete(terminalId)
        this.reportedFrom.delete(terminalId)
    }

    /** The conversation of the Claude running in `terminalId` now, or null: none is known, or more than one. */
    conversationOf(terminalId: string): string | null {
        const entry = this.inTerminals.get(terminalId)
        return entry && isAlive(entry.pid) ? entry.sessionId : null
    }

    async tick(): Promise<void> {
        if (this.running) return
        this.running = true
        try {
            await this.sync()
        } catch (e) {
            console.warn('[ClaudeSessionSync] sync failed:', e)
        } finally {
            this.running = false
        }
    }

    private async sync(): Promise<void> {
        this.readRegistry()

        const ptyPids = this.deps.ptyPids()
        if (ptyPids.size === 0) return

        const live = [...this.entries.values()].filter((entry) => isAlive(entry.pid))
        const liveKeys = new Set(live.map(placementKey))
        for (const key of [...this.placements.keys()]) {
            if (!liveKeys.has(key)) this.placements.delete(key)
        }
        const unplaced = live.filter((entry) => !this.placements.has(placementKey(entry)))
        if (unplaced.length > 0) {
            // One process table per tick, and only when a new Claude process appeared.
            const processes = await (this.deps.processes ?? readProcesses)()
            // `ps` failed: try again next tick rather than caching "not ours" for good.
            if (processes.size === 0) return
            for (const entry of unplaced) {
                this.placements.set(placementKey(entry), place(entry.pid, processes, ptyPids))
            }
        }

        const terminals = new Set(ptyPids.values())
        const best = new Map<string, { entry: RegistryEntry; sessionId: string; depth: number; tied: boolean; process: string; startedAt: number; argv: string }>()
        for (const entry of live) {
            const placement = this.placements.get(placementKey(entry))
            if (!placement || !terminals.has(placement.terminalId)) continue
            const current = best.get(placement.terminalId)
            if (!current || placement.depth < current.depth) {
                best.set(placement.terminalId, { entry, sessionId: entry.sessionId, depth: placement.depth, tied: false, process: placementKey(entry), startedAt: entry.startedAt, argv: placement.argv })
            } else if (placement.depth === current.depth && entry.sessionId !== current.sessionId) {
                current.tied = true
            }
        }

        this.inTerminals = new Map([...best].filter(([, choice]) => !choice.tied).map(([terminalId, choice]) => [terminalId, choice.entry]))

        // the saved links, read once and only when a repeat is about to be skipped
        let links: ReadonlyMap<string, StoredLink> | undefined | null = null
        const repeat = (terminalId: string, id: string, process: string): boolean => {
            if (this.reported.get(terminalId) !== id) return false
            if (links === null) links = this.deps.storedLinks?.()
            const link = links?.get(terminalId)
            if (!link || (link.cliSessionId === id)) {
                // a restarted process on the same id is the one later passes compare against (Codex re-review)
                this.reportedFrom.set(terminalId, process)
                return true
            }
            return Boolean(link.cliSessionId) && this.reportedFrom.get(terminalId) === process
        }
        for (const [terminalId, choice] of best) {
            // Two Claude processes side by side in one shell: no way to tell which is "the" session.
            if (choice.tied) continue
            if (repeat(terminalId, choice.sessionId, choice.process)) continue
            const sameProcess = this.reportedFrom.get(terminalId) === choice.process
            this.reported.set(terminalId, choice.sessionId)
            this.reportedFrom.set(terminalId, choice.process)
            this.deps.onConversation(terminalId, choice.sessionId, { startedAt: choice.startedAt, argv: choice.argv, sameProcess })
        }
    }

    private readRegistry(): void {
        const dir = path.join(this.deps.configDir(), 'sessions')
        if (!existsSync(dir)) return

        const present = new Set<string>()
        for (const name of readdirSync(dir)) {
            if (!/^\d+\.json$/.test(name)) continue
            present.add(name)
            const file = path.join(dir, name)
            let mtime: number
            try {
                mtime = statSync(file).mtimeMs
            } catch {
                continue
            }
            if (this.seen.get(name) === mtime) continue
            this.seen.set(name, mtime)

            const entry = parseEntry(file)
            if (entry) this.entries.set(name, entry)
            else this.entries.delete(name)
        }
        for (const name of [...this.entries.keys()]) {
            if (present.has(name)) continue
            this.entries.delete(name)
            this.seen.delete(name)
        }
    }
}

function parseEntry(file: string): RegistryEntry | null {
    try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as {
            pid?: unknown
            sessionId?: unknown
            startedAt?: unknown
            kind?: unknown
            entrypoint?: unknown
        }
        if (raw.kind !== undefined && raw.kind !== 'interactive') return null
        // Claude Code 2.1.355 registers a one-shot `claude -p` as kind "interactive" too; only its entrypoint
        // ("sdk-cli" against "cli") tells it apart (measured 2026-12-22).
        if (typeof raw.entrypoint === 'string' && raw.entrypoint.startsWith('sdk')) return null
        if (typeof raw.pid !== 'number' || typeof raw.sessionId !== 'string' || !raw.sessionId) return null
        return { pid: raw.pid, sessionId: raw.sessionId, startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : 0 }
    } catch {
        // Claude rewrites the file in place; a half-written read is retried at the next change.
        return null
    }
}

function placementKey(entry: RegistryEntry): string {
    return `${entry.pid}:${entry.startedAt}`
}

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (e) {
        // EPERM: alive but someone else's — not ours either way, but not dead.
        return (e as NodeJS.ErrnoException).code === 'EPERM'
    }
}

/**
 * Walks up from `pid` to the first terminal shell, within MAX_DEPTH steps. A Claude below another agent is a tool
 * that agent runs, however close to the shell: the terminal's conversation is the other agent's.
 */
function place(pid: number, processes: Map<number, ProcessRow>, ptyPids: Map<number, string>): Placement | null {
    let current = pid
    for (let depth = 1; depth <= MAX_DEPTH; depth++) {
        const parent = processes.get(current)?.ppid
        if (parent === undefined || parent <= 1) return null
        const terminalId = ptyPids.get(parent)
        if (terminalId) return { terminalId, depth, argv: processes.get(pid)!.argv }
        if (isOtherAgent(processes.get(parent))) return null
        current = parent
    }
    return null
}

const OTHER_AGENTS = new Set(['agy', 'opencode'])

function isOtherAgent(row: ProcessRow | undefined): boolean {
    if (!row) return false
    const command = row.argv.split(/\s+/)[0]
    if (OTHER_AGENTS.has(path.basename(command))) return true
    return classifyAgentProcess({ pid: 0, ppid: row.ppid, pgid: 0, tpgid: 0, startedAt: 0, command, argv: row.argv }) === 'codex'
}

function readProcesses(): Promise<Map<number, ProcessRow>> {
    return new Promise((resolve) => {
        execFile('ps', ['-axww', '-o', 'pid=,ppid=,args='], { maxBuffer: 32 * 1024 * 1024, env: PS_ENV, ...COMMAND_LIMIT }, (error, stdout) => {
            const processes = new Map<number, ProcessRow>()
            if (error) {
                resolve(processes)
                return
            }
            for (const line of stdout.split('\n')) {
                const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
                if (match) processes.set(Number(match[1]), { ppid: Number(match[2]), argv: match[3].trim() })
            }
            resolve(processes)
        })
    })
}
