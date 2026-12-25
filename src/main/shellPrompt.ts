import { execFile } from 'child_process'
import { basename } from 'path'
import { promisify } from 'util'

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

const ANSWER_WITHIN_MS = 1_000

export type RunCommand = (file: string, args: string[]) => Promise<string>

const runCommand: RunCommand = async (file, args) =>
    (await promisify(execFile)(file, args, { timeout: ANSWER_WITHIN_MS, env: { ...process.env, LC_ALL: 'C' } })).stdout

/** `prompt`: a shell's line editor. `shell`: a shell that is busy, or has no line editor. `program`: anything else, and when it cannot be told. */
export type TerminalReader = 'prompt' | 'shell' | 'program'

/**
 * What reads the line typed into this terminal now.
 *
 * The program in front being a shell is not enough: zsh and bash are in front too while they set a command up, and an
 * agent started from an rc file or inside `( … )` runs in the shell's own group. The terminal's modes tell them apart
 * (measured 2026-12-25 with zsh, bash and sh of macOS 26, fish 4.10.0 and nu 0.118.0): reading a line, the editor has
 * `-icanon` with `isig`; the shell working has `icanon`; Node's raw mode, as cfmakeraw, has `-isig`. So has nu's editor,
 * but then nu is alone in its group, where an agent would be beside it.
 */
export async function terminalReader(shellPid: number, run: RunCommand = runCommand): Promise<TerminalReader> {
    try {
        const shell = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(await run('/bin/ps', ['-o', 'tpgid=,tty=,args=', '-p', String(shellPid)]))
        if (!shell) return 'program'
        const [, group, tty, shellArgs] = shell
        const [front, modes] = await Promise.all([
            Number(group) === shellPid ? shellArgs : run('/bin/ps', ['-o', 'args=', '-p', group]),
            run('/bin/stty', [process.platform === 'darwin' ? '-f' : '-F', `/dev/${tty}`, '-a'])
        ])
        const [program, ...options] = front.trim().split(/\s+/)
        if (!SHELL_NAMES.test(basename(program).replace(/^-/, '')) || !readsTheTerminal(options)) return 'program'
        const flags = new Set(modes.split(/[\s;]+/))
        if (flags.has('icanon')) return 'shell'
        if (!flags.has('-icanon')) return 'program'
        if (flags.has('isig')) return 'prompt'
        const groups = (await run('/bin/ps', ['-o', 'pgid=', '-t', tty])).trim().split(/\s+/)
        return groups.filter((id) => id === group).length === 1 ? 'prompt' : 'program'
    } catch {
        return 'program'
    }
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
