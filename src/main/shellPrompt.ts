import { execFile } from 'child_process'
import { basename } from 'path'
import { promisify } from 'util'
import { isValidTmuxName, REMOTE_TMUX_SOCKET, shQuote, type RemoteTmuxRef } from '../shared/remoteSession'
import { parseAgentProcesses, type AgentProcess } from './CodexSessionLocator'

/** A login shell's own name, as `ps` shows it (without the leading `-`). */
export const SHELL_NAMES = /^(zsh|bash|sh|dash|ksh|mksh|tcsh|csh|fish|nu|xonsh|elvish|pwsh|powershell)$/

/** Their value is the next word: `-o extendedglob` · `-fio nocorrect` · `+o` · bash's `-O` and `--rcfile` · zsh's `--emulate` · nu's `--config`. */
const TAKES_NEXT_WORD = /^(?:[-+][A-Za-z]*[oO]|--(?:rcfile|init-file|emulate|config|env-config|plugin-config))$/
/** `-c` among the letters before an `o`: what follows an `o` is a name, as in zsh's `-ocorrect`. */
const RUNS_A_COMMAND = /^(?:-[A-Zabd-np-z]*c|--commands?(?:=|$))/

/** No script and no `-c`: the launcher of an ssh session is `sh <file>`, and what is typed there goes to another machine. */
function readsTheTerminal(options: string[]): boolean {
    for (let i = 0; i < options.length; i++) {
        if (!/^[-+]/.test(options[i]) || RUNS_A_COMMAND.test(options[i])) return false
        if (TAKES_NEXT_WORD.test(options[i])) i++
    }
    return true
}

/** `own`: the name of that Mac's login shell, which may be none of the usual ones. */
function isShell(row: AgentProcess, own?: string): boolean {
    const name = basename(row.command).replace(/^-/, '')
    return SHELL_NAMES.test(name) || name === own
}

const readsCommands = (row: AgentProcess, own?: string): boolean => isShell(row, own) && readsTheTerminal(row.argv.trim().split(/\s+/).slice(1))

/** Still under the process `root`: what an ended program left running is handed to launchd or init. */
function isUnder(row: AgentProcess, root: number, rows: AgentProcess[]): boolean {
    // ps reads one process after another: a pid given out again meanwhile can close a circle of parents
    const seen = new Set<number>()
    for (let at: AgentProcess | undefined = row; at && !seen.has(at.pid); ) {
        if (at.ppid === root) return true
        seen.add(at.pid)
        const { ppid }: AgentProcess = at
        at = rows.find((parent) => parent.pid === ppid)
    }
    return false
}

/** What this terminal runs in the group of `front`, besides it. */
const besides = (front: AgentProcess, root: number, rows: AgentProcess[]): AgentProcess[] =>
    rows.filter((row) => row.pgid === front.pgid && row.pid !== front.pid && row.pid !== root && isUnder(row, root, rows))

/** `( agent; more )`: zsh and bash run it in a copy of themselves, which ps shows under its parent's argv, and which waits for the agent. */
const isWaitingCopy = (front: AgentProcess, rows: AgentProcess[], beside: AgentProcess[]): boolean =>
    rows.some((row) => row.pid === front.ppid && row.argv === front.argv) && beside.some((row) => !readsCommands(row))

/**
 * A shell reading commands, by the processes alone: the terminal's own, or another one with no script or -c to run. With
 * something `beside` it only the terminal's modes tell which of them reads (readerOf).
 */
export function isShellInput(front: AgentProcess, shellPid: number, rows: AgentProcess[]): boolean {
    const reads = isShell(front) && (front.pid === shellPid || readsCommands(front))
    return reads && !isWaitingCopy(front, rows, besides(front, shellPid, rows))
}

export const hasCompany = (front: AgentProcess, shellPid: number, rows: AgentProcess[]): boolean => besides(front, shellPid, rows).length > 0

/** `prompt`: a shell's line editor. `shell`: a shell that is busy, or has no line editor. `program`: anything else. */
export type TerminalReader = 'prompt' | 'shell' | 'program'

/**
 * What reads the keys of a terminal, from its `root` process, the processes on it and its modes (`stty -a`); null when
 * they do not tell. The one rule for every look, on this Mac and on another.
 *
 * The program in front being a shell is not enough: zsh and bash are in front too while they set a command up, and an
 * agent started from an rc file or inside `( … )` runs in the shell's own group, as does a job an rc file left there.
 * The terminal's modes tell them apart (measured 2026-12-25 with zsh, bash and sh of macOS 26, fish 4.10.0 and nu
 * 0.118.0): reading a line, the editor has `-icanon` with `isig`; the shell working has `icanon`; Node's raw mode, as
 * cfmakeraw, has `-isig`. So has nu's editor, but then nu is alone in its group, where an agent would be beside it.
 */
export function readerOf(root: number, rows: AgentProcess[], modes: string, own?: string): TerminalReader | null {
    const group = rows.find((row) => row.pid === root)?.tpgid
    if (group === undefined) return null
    const front = rows.find((row) => row.pid === group)
    // what led the group can be over before the rest of it: cat words | agent
    if (!front) return rows.some((row) => row.pgid === group && isUnder(row, root, rows)) ? 'program' : null
    if (!readsCommands(front, own)) return 'program'
    const beside = besides(front, root, rows)
    const flags = new Set(modes.split(/[\s;]+/))
    if (flags.has('-icanon')) return flags.has('isig') || beside.length === 0 ? 'prompt' : 'program'
    if (flags.has('icanon')) return isWaitingCopy(front, rows, beside) ? 'program' : 'shell'
    return beside.length === 0 ? 'shell' : null
}

/** Where a session's terminal is: its shell's pid (this Mac, or another's terminal daemon), or a tmux session. */
export type AskedTerminal = { pid: number } | { tmux: RemoteTmuxRef }

/**
 * Prints the modes of that terminal and its processes between two `mark` lines, the first with the root's pid and the
 * login shell's name (or `unaskable`); null for a terminal that cannot be named safely.
 */
export function readerScript(terminal: AskedTerminal, mark: string): string | null {
    let root: string
    const before: string[] = []
    if ('pid' in terminal) {
        if (!Number.isInteger(terminal.pid) || terminal.pid <= 0) return null
        root = String(terminal.pid)
    } else {
        const { socket, name } = terminal.tmux
        if (!isValidTmuxName(name)) return null
        before.push(`command -v tmux >/dev/null 2>&1 || { echo "${mark} unaskable"; echo "${mark} end"; exit 0; }`)
        root = `$(tmux${socket === 'default' ? '' : ` -L ${REMOTE_TMUX_SOCKET}`} list-panes -t ${shQuote(`=${name}:`)} -F '#{pane_active} #{pane_pid}' 2>/dev/null | sed -n 's/^1 //p' | head -n 1)`
    }
    return [
        ...before,
        `root=${root}`,
        '[ -n "$root" ] || exit 1',
        'tty=$(ps -o tty= -p "$root" | tr -d " ")',
        'case "$tty" in ""|"?"*) exit 1 ;; esac',
        `echo "${mark} $root \${SHELL##*/}"`,
        'LC_ALL=C ps -ww -t "$tty" -o pid= -o ppid= -o pgid= -o tpgid= -o lstart= -o args=',
        `echo "${mark} modes"`,
        // BSD's and GNU's name for the same option
        'LC_ALL=C stty -f "/dev/$tty" -a 2>/dev/null || LC_ALL=C stty -F "/dev/$tty" -a 2>/dev/null',
        `echo "${mark} end"`
    ].join('\n')
}

function parseReader(output: string, mark: string, countsOwnShell: boolean): TerminalReader | 'unaskable' | null {
    const lines = output.split('\n')
    const from = lines.findIndex((line) => line.startsWith(`${mark} `))
    const to = lines.indexOf(`${mark} end`)
    if (from < 0 || to <= from) return null
    const [root, own] = lines[from].slice(mark.length + 1).split(' ')
    if (root === 'unaskable') return root
    const modes = lines.indexOf(`${mark} modes`)
    const rows = parseAgentProcesses(lines.slice(from + 1, modes).join('\n'))
    return rows && readerOf(Number(root), rows, lines.slice(modes + 1, to).join('\n'), countsOwnShell ? own : undefined)
}

/**
 * What takes the words typed into a session: a shell runs them as commands. `unaskable`: that Mac cannot tell of this
 * terminal at all (no tmux there), however often it is asked.
 */
export type ForegroundReader = 'shell' | 'program' | 'unaskable'

/** Another Mac is given this long to answer: someone's message waits for it. */
export const FOREGROUND_READ_MS = 3_000

export function readForeground(output: string, mark: string): ForegroundReader | null {
    const reader = parseReader(output, mark, true)
    return reader === 'prompt' ? 'shell' : reader
}

const ANSWER_WITHIN_MS = 1_000

export type RunCommand = (file: string, args: string[]) => Promise<string>

export const runWithin = (timeout: number): RunCommand => async (file, args) =>
    (await promisify(execFile)(file, args, { timeout, env: { ...process.env, LC_ALL: 'C' } })).stdout

const runCommand = runWithin(ANSWER_WITHIN_MS)
const MARK = '__CLIM_READS__'

/** What reads the line typed into this terminal now; `program` when it cannot be told, and for a shell whose editor was not measured. */
export async function terminalReader(shellPid: number, run: RunCommand = runCommand): Promise<TerminalReader> {
    const output = await run('/bin/sh', ['-c', readerScript({ pid: shellPid }, MARK) ?? 'exit 1']).catch(() => '')
    const reader = parseReader(output, MARK, false)
    return reader === null || reader === 'unaskable' ? 'program' : reader
}

/** The same look for words that must not reach a shell; null when it cannot be told. */
export async function foregroundReaderOf(shellPid: number, run: RunCommand): Promise<ForegroundReader | null> {
    const script = readerScript({ pid: shellPid }, MARK)
    return script ? readForeground(await run('/bin/sh', ['-c', script]).catch(() => ''), MARK) : null
}

const MULTIPLEXERS = new Set(['tmux', 'screen'])

/** tmux or screen reads the line, and what runs in it is no child of this terminal's shell: neither can be told from here. */
export async function multiplexerInFront(shellPid: number, run: RunCommand = runCommand): Promise<boolean> {
    try {
        const group = (await run('/bin/ps', ['-o', 'tpgid=', '-p', String(shellPid)])).trim()
        const argv = (await run('/bin/ps', ['-o', 'args=', '-p', group])).trim()
        return MULTIPLEXERS.has(basename(argv.split(/\s/)[0]))
    } catch {
        return false
    }
}
