import { execFile } from 'child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'fs'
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
 *
 * `<config>` is the process's own CLAUDE_CONFIG_DIR: agent-swap (`cswap run`) gives each account a folder. A Claude in
 * a terminal that the known folders do not list is asked for its own, and that folder is read from then on.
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

/** A program shows itself this soon after the line that starts it, a launcher that signs in first included. */
const STARTS_WITHIN_MS = 60_000
const LOOK_AGAIN_MS = 20_000
/** `ps` tells a start in whole seconds. */
const START_SLACK_MS = 3_000

interface RegistryEntry {
    pid: number
    sessionId: string
    /** Distinguishes a reused pid from the process the cache saw before. */
    startedAt: number
    /** The configuration folder it runs with; undefined: the app's own. */
    home?: string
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
    /** Its configuration folder, when that is not the app's own. */
    home?: string
    /** `pid:startedAt`, with that folder. */
    process?: string
}

/** What a session has saved of its agent conversation (config.json). */
export interface StoredLink {
    cliToolName?: string
    cliSessionId?: string
    claudeConfigDir?: string
}

export interface ClaudeSessionSyncDeps {
    /** Where Claude Code keeps its state (CLAUDE_CONFIG_DIR or ~/.claude). */
    configDir: () => string
    /** Pid of each terminal's shell → terminal id. */
    ptyPids: () => Map<number, string>
    /**
     * The conversation running in `terminalId` is `sessionId`. Called on a change, and for a Claude with a folder of its own
     * also when another process holds the same one: it may run with other options. `false`: ask again at the next pass.
     */
    onConversation: (terminalId: string, sessionId: string, found: FoundClaude) => unknown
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
    /** When a line was last entered in a terminal, by `performance.now()`: only then can a program have started there. */
    lineEnteredAt?: (terminalId: string) => number | undefined
    /** The configuration folders processes were started with; `readClaudeHomes` when absent. */
    homesOf?: (pids: number[]) => Promise<Map<number, string[]> | null>
    intervalMs?: number
}

export interface ProcessRow {
    ppid: number
    argv: string
    startedAt?: number
}

export class ClaudeSessionSync {
    private timer: NodeJS.Timeout | null = null
    private running = false
    /** Configuration folders found beside the app's own. */
    private readonly homes = new Set<string>()
    /** The last look for a Claude the known folders do not list, by terminal, and the other agent it saw there. */
    private readonly looks = new Map<string, { shellPid: number; at: number; otherAgent?: number }>()
    /** Processes asked for their folder already: it never changes. */
    private readonly asked = new Map<number, string>()
    /** registry file → mtime of the last read, so unchanged files are not parsed again. */
    private readonly seen = new Map<string, number>()
    private readonly entries = new Map<string, RegistryEntry>()
    /** Conversations of `claude --bg` jobs, which run in no terminal. Kept after the job: its last hook comes later than its file goes. */
    private readonly detached = new Set<string>()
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
        if (!entry || !isAlive(entry.pid)) return null
        // /clear and /resume rewrite its file between two passes
        const now = parseEntry(path.join(entry.home ?? this.deps.configDir(), 'sessions', `${entry.pid}.json`))
        return now?.startedAt === entry.startedAt ? now.sessionId : entry.sessionId
    }

    /** Whether `conversation` is a background job's, and not the one of the Claude that runs in the terminal. */
    isDetachedFrom(terminalId: string, conversation: string): boolean {
        const own = this.conversationOf(terminalId)
        if (!own || own === conversation) return false
        try { this.readRegistry() } catch { return false }
        return this.detached.has(conversation)
    }

    /** The configuration folders known to hold a Claude of this Mac, the app's own first. */
    knownHomes(): string[] {
        return [this.deps.configDir(), ...this.homes]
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

        let live = this.liveEntries()
        // One process table per tick, and only when a new Claude process appeared or may have.
        let processes: Map<number, ProcessRow> | undefined
        const unlisted = this.terminalsToLookAt(ptyPids, live)
        if (unlisted.length > 0) {
            processes = await (this.deps.processes ?? readProcesses)()
            // `ps` failed: try again next tick rather than caching "not ours" for good.
            if (processes.size === 0) return
            if (await this.findHomes(processes, ptyPids, live)) {
                const at = performance.now()
                const others = new Map([...processes].flatMap(([pid, row]) => {
                    const terminalId = isOtherAgent(row) ? place(pid, processes!, ptyPids)?.terminalId : undefined
                    return terminalId ? [[terminalId, pid] as const] : []
                }))
                for (const [shellPid, terminalId] of unlisted) this.looks.set(terminalId, { shellPid, at, otherAgent: others.get(terminalId) })
            }
            this.readRegistry()
            live = this.liveEntries()
        }
        const liveKeys = new Set(live.map(placementKey))
        for (const key of [...this.placements.keys()]) {
            if (!liveKeys.has(key)) this.placements.delete(key)
        }
        const unplaced = live.filter((entry) => !this.placements.has(placementKey(entry)))
        if (unplaced.length > 0) {
            processes ??= await (this.deps.processes ?? readProcesses)()
            if (processes.size === 0) return
            for (const entry of unplaced) {
                // no words of it in this table
                if (entry.home && !processes.has(entry.pid)) continue
                this.placements.set(placementKey(entry), isLeftOver(entry, processes.get(entry.pid)) ? null : place(entry.pid, processes, ptyPids))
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
        const repeat = (terminalId: string, id: string, process: string, home: string | undefined): boolean => {
            if (this.reported.get(terminalId) !== id) return false
            if (links === null) links = this.deps.storedLinks?.()
            const link = links?.get(terminalId)
            if (home && this.reportedFrom.get(terminalId) !== process) return false
            if (!link || (link.cliSessionId === id && link.claudeConfigDir === home)) {
                // a restarted process on the same id is the one later passes compare against (Codex re-review)
                this.reportedFrom.set(terminalId, process)
                return true
            }
            return Boolean(link.cliSessionId) && this.reportedFrom.get(terminalId) === process
        }
        for (const [terminalId, choice] of best) {
            // Two Claude processes side by side in one shell: no way to tell which is "the" session.
            if (choice.tied) continue
            const { home } = choice.entry
            if (repeat(terminalId, choice.sessionId, choice.process, home)) continue
            const sameProcess = this.reportedFrom.get(terminalId) === choice.process
            const answer = this.deps.onConversation(terminalId, choice.sessionId, { startedAt: choice.startedAt, argv: choice.argv, sameProcess, ...(home ? { home, process: choice.process } : {}) })
            if (answer === false) {
                this.placements.delete(choice.process)
                continue
            }
            this.reported.set(terminalId, choice.sessionId)
            this.reportedFrom.set(terminalId, choice.process)
        }
    }

    /** One entry per process: two folders can name the same pid — a file left by an earlier process, or a link. */
    private liveEntries(): RegistryEntry[] {
        const byPid = new Map<number, RegistryEntry>()
        for (const entry of this.entries.values()) {
            const other = byPid.get(entry.pid)
            if (!other || entry.startedAt > other.startedAt || (entry.startedAt === other.startedAt && !other.home)) byPid.set(entry.pid, entry)
        }
        return [...byPid.values()].filter((entry) => isAlive(entry.pid))
    }

    /** Terminals without a listed Claude where one may run by now: new ones, and those a line was just entered in. */
    private terminalsToLookAt(ptyPids: Map<number, string>, live: RegistryEntry[]): Array<[number, string]> {
        const listed = new Set(live.map((entry) => this.placements.get(placementKey(entry))?.terminalId))
        const now = performance.now()
        const again = Math.min(LOOK_AGAIN_MS, 2 * (this.deps.intervalMs ?? DEFAULT_INTERVAL_MS))
        const present = new Set(ptyPids.values())
        for (const terminalId of [...this.looks.keys()]) if (!present.has(terminalId)) this.looks.delete(terminalId)
        return [...ptyPids].filter(([shellPid, terminalId]) => {
            if (listed.has(terminalId)) return false
            const look = this.looks.get(terminalId)
            if (!look || look.shellPid !== shellPid) return true
            const enteredAt = this.deps.lineEnteredAt?.(terminalId)
            if (enteredAt === undefined || now - enteredAt > STARTS_WITHIN_MS) return false
            // lines go to the other agent as long as it runs there
            if (look.otherAgent !== undefined && isAlive(look.otherAgent)) return now - look.at >= STARTS_WITHIN_MS
            return look.at < enteredAt || now - look.at >= again
        })
    }

    /** Learns the folders of the terminals' Claudes that no known folder lists. False: they could not be read now. */
    private async findHomes(processes: Map<number, ProcessRow>, ptyPids: Map<number, string>, live: RegistryEntry[]): Promise<boolean> {
        for (const [pid, argv] of [...this.asked]) if (processes.get(pid)?.argv !== argv) this.asked.delete(pid)
        const listed = new Set(live.map((entry) => entry.pid))
        const pids = [...processes].filter(([pid, row]) => !listed.has(pid) && !this.asked.has(pid) && agentOf(row) === 'claude' && place(pid, processes, ptyPids)).map(([pid]) => pid)
        if (pids.length === 0) return true
        const homes = await (this.deps.homesOf ?? readClaudeHomes)(pids)
        if (!homes) return false
        for (const pid of pids) {
            this.asked.set(pid, processes.get(pid)!.argv)
            for (const home of homes.get(pid) ?? []) this.addHome(home)
        }
        return true
    }

    private addHome(home: string): void {
        if (!isSameFolder(home, this.deps.configDir())) this.homes.add(home)
    }

    private readRegistry(): void {
        const present = new Set<string>()
        const own = this.deps.configDir()
        // a link in one folder can name the next: a Set takes it into the same walk
        this.readFolder(own, undefined, present)
        for (const home of this.homes) this.readFolder(home, home, present)
        for (const file of [...this.entries.keys()]) if (!present.has(file)) this.entries.delete(file)
        for (const file of [...this.seen.keys()]) if (!present.has(file)) this.seen.delete(file)
    }

    private readFolder(folder: string, home: string | undefined, present: Set<string>): void {
        const dir = path.join(folder, 'sessions')
        if (!existsSync(dir)) return
        for (const name of readdirSync(dir)) {
            if (!/^\d+\.json$/.test(name)) continue
            const file = path.join(dir, name)
            present.add(file)
            let mtime: number
            try {
                mtime = statSync(file).mtimeMs
            } catch {
                continue
            }
            if (this.seen.get(file) === mtime) continue
            this.seen.set(file, mtime)

            const entry = parseEntry(file, (job) => this.detached.add(job))
            if (!entry) {
                this.entries.delete(file)
                continue
            }
            const linked = linkedClaudeHome(file, 2)
            if (linked) this.addHome(linked)
            this.entries.set(file, { ...entry, home: linked && !isSameFolder(linked, this.deps.configDir()) ? linked : home })
        }
    }
}

/**
 * The configuration folder a file really belongs to when it is a link into another one, `depth` folders above it
 * (`sessions/<pid>.json` 2, `projects/<folder>/<id>.jsonl` 3). Undefined for a file of its own folder.
 */
export function linkedClaudeHome(file: string, depth: 2 | 3): string | undefined {
    try {
        if (!lstatSync(file).isSymbolicLink()) return undefined
        const home = path.resolve(realpathSync(file), ...Array<string>(depth).fill('..'))
        return existsSync(path.join(home, 'projects')) || existsSync(path.join(home, 'sessions')) ? home : undefined
    } catch {
        return undefined
    }
}

function parseEntry(file: string, onJob?: (conversation: string) => void): RegistryEntry | null {
    try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as {
            pid?: unknown
            sessionId?: unknown
            startedAt?: unknown
            kind?: unknown
            entrypoint?: unknown
        }
        if (raw.kind === 'bg' && typeof raw.sessionId === 'string') onJob?.(raw.sessionId)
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

/** The program that has the pid is no Claude and began after the file was written: its Claude is gone. */
function isLeftOver(entry: RegistryEntry, row: ProcessRow | undefined): boolean {
    return row?.startedAt !== undefined && entry.startedAt > 0 && row.startedAt > entry.startedAt + START_SLACK_MS && agentOf(row) !== 'claude'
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
    return OTHER_AGENTS.has(path.basename(row.argv.split(/\s+/)[0])) || agentOf(row) === 'codex'
}

function agentOf(row: ProcessRow): 'codex' | 'claude' | null {
    return classifyAgentProcess({ pid: 0, ppid: row.ppid, pgid: 0, tpgid: 0, startedAt: 0, command: row.argv.split(/\s+/)[0], argv: row.argv })
}

function readProcesses(): Promise<Map<number, ProcessRow>> {
    return new Promise((resolve) => {
        execFile('ps', ['-axww', '-o', 'pid=,ppid=,lstart=,args='], { maxBuffer: 32 * 1024 * 1024, env: PS_ENV, ...COMMAND_LIMIT }, (error, stdout) => {
            const processes = new Map<number, ProcessRow>()
            if (error) {
                resolve(processes)
                return
            }
            for (const line of stdout.split('\n')) {
                const match = /^\s*(\d+)\s+(\d+)\s+(?:(\w{3} \w{3} [ \d]\d [\d:]{8} \d{4})\s+)?(.+)$/.exec(line)
                if (match) processes.set(Number(match[1]), { ppid: Number(match[2]), argv: match[4].trim(), ...(match[3] ? { startedAt: Date.parse(match[3]) } : {}) })
            }
            resolve(processes)
        })
    })
}

/** `ps` prints a process's environment behind its command, one blank between two settings and no quotes around a value. */
const CONFIG_DIR_SETTING = /(?:^|\s)CLAUDE_CONFIG_DIR=(.*?)(?=\s[A-Za-z_][A-Za-z0-9_]*=|\n|$)/g

/**
 * The existing folders CLAUDE_CONFIG_DIR names for each process; none for one that runs with Claude's usual folder. More
 * than one when its own words hold the setting too: the process's registry file tells which. Null: `ps` did not answer.
 * An environment holds keys: only that setting is taken out of it, and the rest is dropped here. The value stays as it was
 * written: Claude Code names its keychain entry by it.
 */
export function readClaudeHomes(pids: number[]): Promise<Map<number, string[]> | null> {
    return new Promise((resolve) => {
        execFile('ps', ['eww', '-o', 'pid=,command=', '-p', pids.join(',')], { maxBuffer: 32 * 1024 * 1024, env: PS_ENV, ...COMMAND_LIMIT }, (error, stdout) => {
            // one that ended meanwhile is no failure: `ps` then exits 1 and lists the others
            if (error && !stdout) return resolve(error.killed || (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : new Map())
            const wanted = new Set(pids)
            const homes = new Map<number, string[]>()
            let pid = 0
            for (const line of stdout.split('\n')) {
                const first = /^\s*(\d+)\s/.exec(line)
                if (first && wanted.has(Number(first[1]))) pid = Number(first[1])
                for (const [, value] of line.matchAll(CONFIG_DIR_SETTING)) {
                    if (path.isAbsolute(value) && isDirectory(value)) homes.set(pid, [...new Set([...(homes.get(pid) ?? []), value])])
                }
            }
            resolve(homes)
        })
    })
}

const isSameFolder = (one: string, other: string): boolean => path.resolve(one) === path.resolve(other)

function isDirectory(folder: string): boolean {
    try {
        return statSync(folder).isDirectory()
    } catch {
        return false
    }
}

/** The conversation Claude process `pid` says it is on, and the folder it says so in; `own` is the app's. */
export async function runningClaude(pid: number, own: string): Promise<{ sessionId: string | null; home?: string }> {
    const homes = await readClaudeHomes([pid])
    const other = (homes?.get(pid) ?? []).filter((home) => !isSameFolder(home, own))
    for (const home of [...other.reverse(), undefined]) {
        const file = path.join(home ?? own, 'sessions', `${pid}.json`)
        const entry = existsSync(file) ? parseEntry(file) : null
        const linked = entry && !home ? linkedClaudeHome(file, 2) : undefined
        if (entry) return { sessionId: entry.sessionId, home: home ?? (linked && !isSameFolder(linked, own) ? linked : undefined) }
    }
    return { sessionId: null, home: other[0] }
}
