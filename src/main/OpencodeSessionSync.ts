import { execFile } from 'child_process'
import { realpathSync, statSync } from 'fs'
import path from 'path'
import { OPENCODE_SESSION_ID, opencodeTitleStart } from './transcript/opencodeTranscript'
import { hasSession, sessionsIn, sessionsTitled } from './transcript/opencodeStore'
import { storedArguments } from '../shared/agentCommand'
import type { StoredLink } from './ClaudeSessionSync'

/**
 * Finds the OpenCode session each terminal shows, so the chat can read it and a restart can resume it
 * (`opencode --session <id>`).
 *
 * OpenCode keeps every session in one SQLite store. The 1.18.15 TUI holds that store open. The 2.4.3 TUI
 * talks to a shared background service, or to its own `serve --stdio` child with `--standalone`. What a
 * terminal shows of its session:
 *
 * 1. The top-level sessions of the process's folder whose title the terminal title OpenCode sets
 *    stands for — `OC | <session title>`, once the first answer named it (ovis paneSession, MIT); several
 *    (a title cut at 40 characters, a title used twice): the one used since the process started. The home
 *    screen and an unnamed session are titled `OpenCode`: no session yet. The title follows a `/sessions`
 *    switch inside the TUI.
 * 2. Without a session title on screen, `--session <id>` / `-s <id>` on the command line.
 *
 * Bound only when exactly one session is left. Two OpenCodes in one folder whose sessions share a title, or
 * a title not written to the store yet, stay unbound until it is clear — a wrong session in the chat is worse
 * than none. Prefer the store open in the TUI or its private server; the shared service uses the default.
 *
 * Cost: a stat of the default store and its WAL per tick, and the terminal titles. The process table and lsof
 * run only when either changed, or at most every FULL_SCAN_MS. With no default store, a title from OpenCode
 * can still indicate a private store to look for.
 */

export interface OpencodeProcess {
    pid: number
    ppid: number
    /** seconds since it started (`ps etime`) */
    age: number
    /** the command line as `ps` prints it (`args`) */
    args: string
}

export interface OpencodeSessionSyncDeps {
    /** the store OpenCode opens by default (`~/.local/share/opencode/opencode.db`), or null */
    defaultStore: () => string | null
    /** pty shell pid → terminal id */
    ptyPids: () => Map<number, string>
    /** the title the terminal's program set (OSC 0/2), or null */
    title: (terminalId: string) => string | null
    /** A terminal's OpenCode shows another session than last reported. `command` starts it again, resumed. */
    onSession: (terminalId: string, sessionId: string, command: string) => void
    /**
     * The link each terminal's session has saved (`cliToolName` · `cliSessionId`), read at most once a pass.
     * The same session found again is told again when the saved link no longer names it and either the link
     * is empty (cleared when an agent exited) or another process holds it now — so another tool or a cleared
     * link in between does not hide the way back (rel-1390). Still the same process under a link another tool
     * took: not told again, or two tools alive in one terminal (one suspended) would take the link from each
     * other every pass. Without it, or for a terminal it does not list, the last report alone decides.
     */
    storedLinks?: () => ReadonlyMap<string, StoredLink>
    intervalMs?: number
    fullScanMs?: number
    /** the process table; `ps` by default */
    processes?: () => Promise<OpencodeProcess[]>
    /** a process's folder and the OpenCode store it holds open; `lsof` by default */
    openFiles?: (pid: number) => Promise<{ cwd: string | null; files: string[] }>
}

const DEFAULT_INTERVAL_MS = 5_000
const DEFAULT_FULL_SCAN_MS = 30_000
/** An opencode deeper under the shell than this is not the terminal's agent. */
const MAX_DEPTH = 4
/** ps prints whole seconds: a session made in the process's first second still counts. */
const START_SLACK_MS = 2_000
const PS_TIMEOUT_MS = 10_000
/** lsof must not hold a tick forever (a network volume): the tick gives up, the next tries again. */
const LSOF_TIMEOUT_MS = 10_000
/** OpenCode 1.x/2.x subcommands outside the full-screen TUI, and CLI-only global switches. */
const NOT_INTERACTIVE = new Set(['acp', 'agent', 'api', 'attach', 'auth', 'completion', 'db', 'debug', 'export', 'github', 'import', 'machine', 'mcp', 'mini', 'models', 'pair', 'plugin', 'pr', 'providers', 'reload', 'run', 'serve', 'service', 'session', 'stats', 'uninstall', 'update', 'upgrade', 'web', '-h', '--help', '-v', '--version', '--wizard', '--completions'])
/** Subcommands with a screen of their own: a stored one is opened again as it was. */
const OWN_SCREEN = new Set(['attach', 'mini'])
/** Its options that take a value, so the value stays with its option. */
const VALUE_FLAGS = new Set(['-m', '--model', '--agent', '--port', '--hostname', '--log-level', '--mdns-domain', '--cors', '--server'])
/** Options that name the session: dropped from a restart command (`--session <id>` is added). */
const SESSION_FLAGS = new Set(['-s', '--session'])
const SESSION_SWITCHES = new Set(['-c', '--continue', '--fork'])
/** What follows is the first prompt. */
const PROMPT_FLAG = /^--prompt(?:=|$)/

export class OpencodeSessionSync {
    private timer: NodeJS.Timeout | null = null
    private running = false
    private mark: string | null = null
    private titles = ''
    private scannedAt = 0
    private readonly reported = new Map<string, string>()
    /** the process each last report came from */
    private readonly reportedFrom = new Map<string, string>()

    constructor(private readonly deps: OpencodeSessionSyncDeps) {}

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
            console.warn('[OpencodeSessionSync] sync failed:', error)
        } finally {
            this.running = false
        }
    }

    private async sync(now: number): Promise<void> {
        const store = this.deps.defaultStore()
        let mark = ''
        try {
            const db = store ? statSync(store) : null
            if (db) {
                let wal = ''
                try {
                    const stat = statSync(`${store}-wal`)
                    wal = `${stat.size}:${stat.mtimeMs}`
                } catch {
                    // no WAL: OpenCode is not running, or checkpointed on exit
                }
                mark = `${db.ino}:${db.mtimeMs}:${wal}`
            }
        } catch {
            // A standalone server can use a different data folder.
        }
        const ptyPids = this.deps.ptyPids()
        if (ptyPids.size === 0) return
        const titled = [...ptyPids.values()].map((id) => ({ id, title: this.deps.title(id) ?? '' }))
        if (!mark && !titled.some(({ title }) => title === 'OpenCode' || opencodeTitleStart(title) !== null)) return
        const titles = titled.map(({ id, title }) => `${id}=${title}`).join('\n')
        if (mark === this.mark && titles === this.titles && now - this.scannedAt < (this.deps.fullScanMs ?? DEFAULT_FULL_SCAN_MS)) return
        const rows = await (this.deps.processes ?? readProcesses)()
        if (rows.length === 0) return // ps failed: next tick tries again
        this.mark = mark
        this.titles = titles
        this.scannedAt = now
        const parents = new Map(rows.map((row) => [row.pid, row.ppid]))
        // a session bound to one terminal is no candidate for another in this pass
        const taken = new Set<string>()
        const found: { terminalId: string; id: string; args: string; pid: number }[] = []
        for (const row of rows) {
            if (!isInteractiveOpencode(row.args)) continue
            const terminalId = terminalOf(row.pid, parents, ptyPids)
            if (!terminalId) continue
            const id = await this.sessionOf(row, terminalId, store, rows, now, taken)
            if (!id) continue
            taken.add(id)
            found.push({ terminalId, id, args: row.args, pid: row.pid })
        }
        // the saved links, read once and only when a repeat is about to be skipped
        let links: ReadonlyMap<string, StoredLink> | undefined | null = null
        const repeat = (terminalId: string, id: string, process: string): boolean => {
            if (this.reported.get(terminalId) !== id) return false
            if (links === null) links = this.deps.storedLinks?.()
            const link = links?.get(terminalId)
            if (!link || (link.cliToolName === 'opencode' && link.cliSessionId === id)) {
                // a restarted process on the same id is the one later passes compare against (Codex re-review)
                this.reportedFrom.set(terminalId, process)
                return true
            }
            return Boolean(link.cliSessionId) && this.reportedFrom.get(terminalId) === process
        }
        for (const { terminalId, id, args, pid } of found) {
            if (repeat(terminalId, id, String(pid))) continue
            this.reported.set(terminalId, id)
            this.reportedFrom.set(terminalId, String(pid))
            this.deps.onSession(terminalId, id, resumableCommand(args))
        }
    }

    private async sessionOf(row: OpencodeProcess, terminalId: string, fallbackStore: string | null, rows: OpencodeProcess[], now: number, taken: Set<string>): Promise<string | null> {
        const openFiles = this.deps.openFiles ?? readOpenFiles
        const open = await openFiles(row.pid)
        const args = opencodeArguments(row.args) ?? []
        let store = storeFromFiles(open.files)
        if (!store && args.includes('--standalone')) {
            const server = rows.find((process) => process.ppid === row.pid && isPrivateServer(process.args))
            if (server) store = storeFromFiles((await openFiles(server.pid)).files)
        } else if (!store && !args.some((word) => word === '--server' || word.startsWith('--server='))) {
            // A client pointed at an explicit URL may be showing sessions from another machine/store.
            store = fallbackStore ?? undefined
        }
        if (!store) return null
        const fromTitle = this.titled(row, terminalId, open.cwd, store, now, taken)
        if (fromTitle !== undefined) return fromTitle
        // no session title on screen yet: the one the command line opened
        const named = namedSession(row.args)
        return named && !taken.has(named) && hasSession(store, named) ? named : null
    }

    /**
     * The session the terminal title names in the process's folder; null when the title names one but not
     * exactly; undefined when it names none (the home screen, an unnamed session). The title follows a
     * `/sessions` switch inside the TUI, so it goes before `--session` (Codex review).
     */
    private titled(row: OpencodeProcess, terminalId: string, cwd: string | null, store: string | null, now: number, taken: Set<string>): string | null | undefined {
        const title = this.deps.title(terminalId)
        if (!title || opencodeTitleStart(title) === null) return undefined
        if (!cwd) return null
        const folders = [...new Set([cwd, realpath(cwd)])]
        // the sessions this title stands for in the process's folder — an older one too: OpenCode switches
        // sessions inside the TUI (`/sessions`) and the title follows
        // counted before the ones other terminals took are left out: by elimination, which terminal is
        // looked at first (the `ps` order) would decide the binding and could swap it (code review)
        const titled = sessionsIn(store, folders, sessionsTitled(store, title))
        const free = (id: string) => (taken.has(id) ? null : id)
        if (titled.length === 1) return free(titled[0].id)
        // the same title twice (a cut title stands for several): the one used since this process started
        const since = now - row.age * 1000 - START_SLACK_MS
        const recent = titled.filter((session) => session.updated >= since)
        return recent.length === 1 ? free(recent[0].id) : null
    }
}

function realpath(folder: string): string {
    try {
        return realpathSync(folder)
    } catch {
        return folder
    }
}

function words(args: string): string[] {
    return args.trim().split(/\s+/).filter(Boolean)
}

/** The words after the opencode program — the native `opencode` (Homebrew runs `opencode.exe`), or a script run by node/bun — or null. */
function opencodeArguments(args: string): string[] | null {
    const all = words(args)
    const program = all[0] ? path.basename(all[0]) : ''
    if (program === 'opencode' || program === 'opencode.exe') return all.slice(1)
    if ((program === 'node' || program === 'bun') && all[1] && path.basename(all[1]) === 'opencode') return all.slice(2)
    return null
}

/** 2.4.3 puts the standalone TUI's SQLite connection in this direct child. */
function isPrivateServer(args: string): boolean {
    const rest = opencodeArguments(args)
    return rest?.[0] === 'serve' && rest.includes('--stdio')
}

function storeFromFiles(files: string[]): string | undefined {
    const stores = files.filter((file) => file.endsWith('.db'))
    return stores.find((file) => path.basename(path.dirname(file)) === 'opencode') ?? stores[0]
}

/** An opencode that shows a session in its TUI: not a subcommand (`run`, `serve`, `session list` …). */
export function isInteractiveOpencode(args: string): boolean {
    const all = opencodeArguments(args)
    if (all === null) return false
    const rest = beforePrompt(all)
    if (rest.some((word) => NOT_INTERACTIVE.has(word.split('=')[0]) && word.startsWith('-'))) return false
    const first = firstPlainWord(rest)
    return first === undefined || !NOT_INTERACTIVE.has(first)
}

function beforePrompt(words: readonly string[]): readonly string[] {
    const prompt = words.findIndex((word) => PROMPT_FLAG.test(word))
    return prompt < 0 ? words : words.slice(0, prompt)
}

/** A subcommand, or the project folder (`opencode ~/work`). */
function firstPlainWord(words: readonly string[]): string | undefined {
    return words.find((word, index) => !word.startsWith('-') && !VALUE_FLAGS.has(words[index - 1] ?? '') && !SESSION_FLAGS.has(words[index - 1] ?? ''))
}

/** The session `--session <id>` / `-s <id>` / `--session=<id>` names, or null. */
export function namedSession(args: string): string | null {
    const rest = beforePrompt(opencodeArguments(args) ?? [])
    for (let i = 0; i < rest.length; i++) {
        const word = rest[i]
        const value = word === '-s' || word === '--session' ? rest[i + 1] : /^--session=(.+)$/.exec(word)?.[1]
        if (value !== undefined) return OPENCODE_SESSION_ID.test(value) ? value : null
    }
    return null
}

/**
 * The command that started opencode, without the session it named and its first prompt, so `--session <id>`
 * can be added. It ends where the prompt begins: `ps` prints no quotes, so a word of the prompt cannot be told
 * from an option after it: only the agent that may not edit is kept there. Options `ps` cannot hand back word for word (quotes, braces) reduce it to `opencode`;
 * a project folder argument is dropped (the restart runs in the session's folder) unless `keepFolder`.
 */
export function resumableCommand(args: string, keepFolder = false): string {
    const rest = opencodeArguments(args)
    if (rest === null) return 'opencode'
    const kept: string[] = ['opencode']
    let i = 0
    for (; i < rest.length; i++) {
        const word = rest[i]
        if (SESSION_SWITCHES.has(word)) continue
        if (SESSION_FLAGS.has(word)) {
            i++
            continue
        }
        if (/^--session=/.test(word)) continue
        if (PROMPT_FLAG.test(word)) break
        if (!word.startsWith('-') && !keepFolder) continue
        kept.push(word)
        if (VALUE_FLAGS.has(word) && i + 1 < rest.length) kept.push(rest[++i])
    }
    const all = words(args)
    const beforeThePrompt = all.slice(0, all.length - rest.length + i)
    return beforeThePrompt.some((word) => /["'{}\\$`]/.test(word)) ? 'opencode' : [...kept, ...restraints(rest.slice(i), kept)].join(' ')
}

function restraints(afterThePrompt: readonly string[], kept: readonly string[]): string[] {
    const plan = afterThePrompt.some((word, i) => word === '--agent=plan' || (word === '--agent' && afterThePrompt[i + 1] === 'plan'))
    return plan && !kept.some((word) => /^--agent(?:=|$)/.test(word)) ? ['--agent', 'plan'] : []
}

/**
 * The stored start command, when it is `opencode` and plain words before a first prompt that may be quoted. A folder stays:
 * another Mac's session is opened by the command the person gave, and its conversation is found by that folder.
 * Anything else, and a subcommand without a screen, (it is typed into the shell on restart) falls back to plain `opencode`.
 */
export function opencodeStartCommand(stored: string | undefined): string {
    // single spaces only: `\s` would take a newline, and the shell runs what follows it (agy review 11-25)
    let command = stored?.trim() ?? ''
    if (!/^opencode(?: [A-Za-z0-9_.:=/@+,~-]+)*$/.test(command)) {
        const rest = storedArguments(command, 'opencode') ?? []
        const options = beforePrompt(rest)
        if (options.length === rest.length || !options.every((word) => /^[A-Za-z0-9_.:=/@+,~-]+$/.test(word))) return 'opencode'
        command = ['opencode', ...options, ...restraints(rest.slice(options.length), options)].join(' ')
    }
    const ownScreen = OWN_SCREEN.has(firstPlainWord(beforePrompt(opencodeArguments(command) ?? [])) ?? '')
    return ownScreen || isInteractiveOpencode(command) ? resumableCommand(command, true) : 'opencode'
}

function terminalOf(pid: number, parents: Map<number, number>, ptyPids: Map<number, string>): string | null {
    let current = pid
    const ownTerminal = ptyPids.get(current)
    if (ownTerminal) return ownTerminal // e.g. `exec opencode` replaces the shell
    for (let depth = 1; depth <= MAX_DEPTH; depth++) {
        const parent = parents.get(current)
        if (parent === undefined || parent <= 1) return null
        const terminalId = ptyPids.get(parent)
        if (terminalId) return terminalId
        current = parent
    }
    return null
}

/** `ps etime`: `[[dd-]hh:]mm:ss` → seconds. */
export function etimeSeconds(value: string): number {
    const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(value.trim())
    if (!match) return 0
    const [, days, hours, minutes, seconds] = match
    return Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes) * 60 + Number(seconds)
}

function readProcesses(): Promise<OpencodeProcess[]> {
    return new Promise((resolve) => {
        execFile('ps', ['-axww', '-o', 'pid=,ppid=,etime=,args='], { maxBuffer: 16 * 1024 * 1024, timeout: PS_TIMEOUT_MS, killSignal: 'SIGKILL' }, (error, stdout) => {
            if (error) return resolve([])
            const rows: OpencodeProcess[] = []
            for (const line of stdout.split('\n')) {
                const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
                if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), age: etimeSeconds(match[3]), args: match[4] })
            }
            resolve(rows)
        })
    })
}

/** The process's folder (`cwd`) and its open files, from one `lsof`. */
function readOpenFiles(pid: number): Promise<{ cwd: string | null; files: string[] }> {
    return new Promise((resolve) => {
        execFile('lsof', ['-a', '-p', String(pid), '-Ffn'], { maxBuffer: 8 * 1024 * 1024, timeout: LSOF_TIMEOUT_MS, killSignal: 'SIGKILL' }, (error, stdout) => {
            // the folder alone, without the store it holds open, would be looked for in the usual store
            if (error?.killed) return resolve({ cwd: null, files: [] })
            // lsof exits 1 when some descriptors could not be read: what it printed still counts
            resolve(parseOpenFiles(stdout ?? ''))
        })
    })
}

/** lsof `-Ffn` output: `f<descriptor>` then `n<name>` lines. */
export function parseOpenFiles(output: string): { cwd: string | null; files: string[] } {
    let cwd: string | null = null
    let descriptor = ''
    const files: string[] = []
    for (const line of output.split('\n')) {
        if (line.startsWith('f')) descriptor = line.slice(1)
        else if (line.startsWith('n')) {
            if (descriptor === 'cwd') cwd = line.slice(1)
            else files.push(line.slice(1))
        }
    }
    return { cwd, files }
}
