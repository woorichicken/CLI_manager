import { execFile, type ChildProcess, type ExecFileException } from 'child_process'
import { realpathSync, statSync } from 'fs'
import path from 'path'
import type { StoredLink } from './ClaudeSessionSync'

/**
 * Finds the Antigravity CLI (`agy`) conversation each terminal runs, so the chat can read it and a
 * restart can resume it (`agy --conversation <id>`).
 *
 * agy picks its own conversation id, writes it nowhere a terminal can see, and holds one lock file
 * for the conversation it shows: `<data dir>/presence/<id>.lock` (agy 1.5.16, measured 2026-11-25
 * with lsof — exactly one per process; the folder also keeps stale locks of finished processes, so a
 * listing proves nothing). The id is read from the locks the agy process itself holds open.
 *
 * Cost: a stat of the presence folder per tick. The process table and lsof run only when that
 * folder changed (a new conversation makes its lock) or, at most, every FULL_SCAN_MS — `/resume`
 * inside agy can reuse an old lock file without touching the folder. No agy data folder: nothing runs.
 */

export interface AgyProcess {
    pid: number
    ppid: number
    /** the command line as `ps` prints it (`args`) */
    args: string
}

export interface AgySessionSyncDeps {
    /** agy's data folder (`~/.gemini/antigravity-cli`) */
    dataDir: () => string
    /** pty shell pid → terminal id */
    ptyPids: () => Map<number, string>
    /** A terminal's agy shows another conversation than last reported. `command` starts it again, resumed. */
    onConversation: (terminalId: string, conversationId: string, command: string) => void
    /**
     * The link each terminal's session has saved (`cliToolName` · `cliSessionId`), read at most once a pass.
     * The same conversation found again is told again when the saved link no longer names it and either the link
     * is empty (cleared when an agent exited) or another process holds it now — so another tool or a cleared
     * link in between does not hide the way back (rel-1390). Still the same process under a link another tool
     * took: not told again, or two tools alive in one terminal (one suspended) would take the link from each
     * other every pass. Without it, or for a terminal it does not list, the last report alone decides.
     */
    storedLinks?: () => ReadonlyMap<string, StoredLink>
    intervalMs?: number
    fullScanMs?: number
    /** timeout for `ps` and `lsof` subprocesses; `EXEC_TIMEOUT_MS` by default */
    execTimeoutMs?: number
    /** override subprocess runner for tests; `child_process.execFile` by default */
    exec?: ExecFileFn
    /** the process table; `ps` by default */
    processes?: () => Promise<AgyProcess[]>
    /** files a process holds open; `lsof` by default */
    openFiles?: (pid: number) => Promise<string[]>
}

export type ExecFileFn = (
    file: string,
    args: readonly string[],
    options: { maxBuffer?: number; timeout?: number; killSignal?: NodeJS.Signals | number },
    callback: (error: ExecFileException | null, stdout: string, stderr: string) => void
) => Pick<ChildProcess, 'kill' | 'stdout' | 'stderr'>

const DEFAULT_INTERVAL_MS = 5_000
const DEFAULT_FULL_SCAN_MS = 30_000
/** ps and lsof must not hold a tick forever (e.g. a stalled network mount): time out so the next tick runs. */
export const EXEC_TIMEOUT_MS = 10_000
/** Hard cap after `timeout` in case a child in uninterruptible sleep never emits `close` after SIGKILL. */
export const EXEC_GRACE_MS = 1_000
/** An agy run deeper under the shell than this is not the terminal's agent (a tool it started, say). */
const MAX_DEPTH = 4
const LOCK = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.lock$/i
/** agy subcommands and one-shot flags: no conversation of their own on screen. */
const NOT_INTERACTIVE = new Set(['acp', 'agent', 'agents', 'changelog', 'help', 'install', 'mcp', 'mic-serve', 'models', 'plugin', 'plugins', 'remote-control', 'update', '-p', '--print', '--prompt', '-h', '--help', '--version', '-v'])

/** agy 1.5.16 options that take a value (`agy --help`), so the value is kept with its option. */
const VALUE_FLAGS = new Set(['--add-dir', '--agent', '--effort', '--input-format', '--json-schema', '--log-file', '--mode', '--model', '--output-format', '--print-timeout', '--project', '--settings'])

export class AgySessionSync {
    private timer: NodeJS.Timeout | null = null
    private running = false
    private folderMark: string | null = null
    private scannedAt = 0
    private readonly reported = new Map<string, string>()
    /** the process each last report came from */
    private readonly reportedFrom = new Map<string, string>()

    constructor(private readonly deps: AgySessionSyncDeps) {}

    start(): void {
        if (this.timer) return
        this.timer = setInterval(() => void this.tick(), this.deps.intervalMs ?? DEFAULT_INTERVAL_MS)
        this.timer.unref?.()
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
    }

    /** A manual link must not suppress the next correction. */
    forget(terminalId: string): void {
        this.reported.delete(terminalId)
        this.reportedFrom.delete(terminalId)
    }

    async tick(now = Date.now()): Promise<void> {
        if (this.running) return
        this.running = true
        try {
            await this.sync(now)
        } catch (error) {
            console.warn('[AgySessionSync] sync failed:', error)
        } finally {
            this.running = false
        }
    }

    private async sync(now: number): Promise<void> {
        const presence = path.join(this.deps.dataDir(), 'presence')
        let mark: string
        // lsof prints resolved paths: a data folder under a symlink (/var → /private/var, a linked ~/.gemini)
        let folders: string[]
        try {
            const stat = statSync(presence)
            mark = `${stat.ino}:${stat.mtimeMs}`
            folders = [presence, realpathSync(presence)]
        } catch {
            return // agy never ran here
        }
        const ptyPids = this.deps.ptyPids()
        if (ptyPids.size === 0) return
        if (mark === this.folderMark && now - this.scannedAt < (this.deps.fullScanMs ?? DEFAULT_FULL_SCAN_MS)) return
        const timeout = this.deps.execTimeoutMs ?? EXEC_TIMEOUT_MS
        const run = this.deps.exec ?? execFile
        const rows = await (this.deps.processes ? this.deps.processes() : readProcesses(timeout, run))
        if (rows.length === 0) return // ps failed: next tick tries again
        const parents = new Map(rows.map((row) => [row.pid, row.ppid]))
        // the saved links, read once and only when a repeat is about to be skipped
        let links: ReadonlyMap<string, StoredLink> | undefined | null = null
        const repeat = (terminalId: string, id: string, process: string): boolean => {
            if (this.reported.get(terminalId) !== id) return false
            if (links === null) links = this.deps.storedLinks?.()
            const link = links?.get(terminalId)
            if (!link || (link.cliToolName === 'agy' && link.cliSessionId === id)) {
                // a restarted process on the same id is the one later passes compare against (Codex re-review)
                this.reportedFrom.set(terminalId, process)
                return true
            }
            return Boolean(link.cliSessionId) && this.reportedFrom.get(terminalId) === process
        }
        let incomplete = false
        for (const row of rows) {
            if (!isInteractiveAgy(row.args)) continue
            const terminalId = terminalOf(row.pid, parents, ptyPids)
            if (!terminalId) continue
            let files: string[]
            try {
                files = await (this.deps.openFiles ? this.deps.openFiles(row.pid) : readOpenFiles(row.pid, timeout, run))
            } catch (error) {
                console.warn('[AgySessionSync] lsof failed:', error)
                incomplete = true
                continue
            }
            const id = lockedConversation(files, folders)
            if (!id || repeat(terminalId, id, String(row.pid))) continue
            this.reported.set(terminalId, id)
            this.reportedFrom.set(terminalId, String(row.pid))
            this.deps.onConversation(terminalId, id, resumableCommand(row.args))
        }
        if (!incomplete) {
            this.folderMark = mark
            this.scannedAt = now
        }
    }
}

/** The one conversation lock among a process's open files, or null (none, or more than one). */
export function lockedConversation(files: readonly string[], presence: string | readonly string[]): string | null {
    const folders = typeof presence === 'string' ? [presence] : presence
    const ids = new Set<string>()
    for (const file of files) {
        if (!folders.includes(path.dirname(file))) continue
        const match = LOCK.exec(path.basename(file))
        if (match) ids.add(match[1].toLowerCase())
    }
    return ids.size === 1 ? [...ids][0] : null
}

function words(args: string): string[] {
    return args.trim().split(/\s+/).filter(Boolean)
}

/** An agy that holds a conversation on screen: not a subcommand, not a one-shot print. */
export function isInteractiveAgy(args: string): boolean {
    const rest = agyArguments(args)
    return rest !== null && !rest.some((word) => NOT_INTERACTIVE.has(word.split('=')[0]))
}

/** The words after the agy program — a native `agy`, or an `agy` script run by node/bun — or null. */
function agyArguments(args: string): string[] | null {
    const all = words(args)
    const program = all[0] ? path.basename(all[0]) : ''
    if (program === 'agy') return all.slice(1)
    if ((program === 'node' || program === 'bun') && all[1] && path.basename(all[1]) === 'agy') return all.slice(2)
    return null
}

/**
 * The command that started agy, without the conversation it named, so `--conversation <id>` can be
 * added: `--conversation X` · `--conversation=X` · `-r X` · `--resume X` · `-c` · `--continue` go. A
 * command line `ps` cannot hand back word for word (quotes, braces) is reduced to plain `agy`.
 */
export function resumableCommand(args: string): string {
    const rest = agyArguments(args)
    if (rest === null || /["'{}\\$`]/.test(args)) return 'agy'
    const kept: string[] = ['agy']
    for (let i = 0; i < rest.length; i++) {
        const word = rest[i]
        if (word === '-c' || word === '--continue') continue
        if (word === '--conversation' || word === '-r' || word === '--resume') {
            i++
            continue
        }
        if (/^--(?:conversation|resume)=/.test(word)) continue
        // a bare word is no option: a first prompt (`agy fix the bug`) would be sent again on every restart
        if (!word.startsWith('-')) continue
        kept.push(word)
        if (VALUE_FLAGS.has(word) && i + 1 < rest.length) kept.push(rest[++i])
    }
    return kept.join(' ')
}

function terminalOf(pid: number, parents: Map<number, number>, ptyPids: Map<number, string>): string | null {
    let current = pid
    for (let depth = 1; depth <= MAX_DEPTH; depth++) {
        const parent = parents.get(current)
        if (parent === undefined || parent <= 1) return null
        const terminalId = ptyPids.get(parent)
        if (terminalId) return terminalId
        current = parent
    }
    return null
}

function readProcesses(timeout = EXEC_TIMEOUT_MS, run: ExecFileFn = execFile): Promise<AgyProcess[]> {
    return new Promise((resolve) => {
        let settled = false
        let hardTimer: NodeJS.Timeout | undefined
        const finish = (rows: AgyProcess[]): void => {
            if (settled) return
            settled = true
            if (hardTimer) clearTimeout(hardTimer)
            resolve(rows)
        }
        const child = run('ps', ['-axww', '-o', 'pid=,ppid=,args='], { maxBuffer: 16 * 1024 * 1024, timeout, killSignal: 'SIGKILL' }, (error, stdout) => {
            if (settled) return
            if (error) return finish([])
            const rows: AgyProcess[] = []
            for (const line of stdout.split('\n')) {
                const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
                if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), args: match[3] })
            }
            finish(rows)
        })
        if (!settled) {
            hardTimer = setTimeout(() => {
                try { child?.kill?.('SIGKILL') } catch {}
                child?.stdout?.destroy()
                child?.stderr?.destroy()
                finish([])
            }, timeout + EXEC_GRACE_MS)
            hardTimer.unref?.()
        }
    })
}

function readOpenFiles(pid: number, timeout = EXEC_TIMEOUT_MS, run: ExecFileFn = execFile): Promise<string[]> {
    return new Promise((resolve, reject) => {
        let settled = false
        let hardTimer: NodeJS.Timeout | undefined
        const finish = (fn: () => void): void => {
            if (settled) return
            settled = true
            if (hardTimer) clearTimeout(hardTimer)
            fn()
        }
        const child = run('lsof', ['-a', '-p', String(pid), '-Fn'], { maxBuffer: 8 * 1024 * 1024, timeout, killSignal: 'SIGKILL' }, (error, stdout) => {
            if (settled) return
            if (error && (error.killed || error.signal === 'SIGKILL' || error.signal === 'SIGTERM' || error.code === 'ETIMEDOUT')) {
                return finish(() => reject(error))
            }
            // lsof exits 1 when some descriptors could not be read: what it printed still counts
            finish(() => resolve((stdout ?? '').split('\n').filter((line) => line.startsWith('n')).map((line) => line.slice(1))))
        })
        if (!settled) {
            hardTimer = setTimeout(() => {
                try { child?.kill?.('SIGKILL') } catch {}
                child?.stdout?.destroy()
                child?.stderr?.destroy()
                finish(() => reject(new Error(`lsof timed out after ${timeout}ms`)))
            }, timeout + EXEC_GRACE_MS)
            hardTimer.unref?.()
        }
    })
}

/**
 * The stored start command, when it is one `resumableCommand` could have made: `agy` and plain flags.
 * Anything else (it is typed into the shell on restart) falls back to plain `agy`.
 */
export function agyStartCommand(stored: string | undefined): string {
    // single spaces only: `\s` would take a newline, and the shell runs what follows it (review 11-25)
    return stored && /^agy(?: [A-Za-z0-9_.:=/@+,-]+)*$/.test(stored.trim()) ? stored.trim() : 'agy'
}
