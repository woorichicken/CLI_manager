import { test, expect } from '@playwright/test'
import { spawnSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { REMOTE_TMUX_SOCKET, remoteInnerScript, remoteLauncherScript, remoteTmuxSessionName, shQuote } from '../../src/shared/remoteSession'
import { sandbox } from './fixtures/fake-ssh-host'

/**
 * T291 — a remote session's tmux pane stuck in copy-mode (2026-12-04, remote-audit-1204). tmux 3.8 turned
 * `mouse` on by default (the macmini's tmux, `-f /dev/null`): a wheel up over a pane that had not asked for the
 * mouse opened copy-mode, and so did Ctrl-B `[` — after that the keys the app sent moved tmux's cursor instead of
 * reaching the agent, and the app showed nothing. Our session now sets `mouse off`, `prefix None` and leaves
 * copy-mode on attach; the launcher turns the app terminal's mouse reports off when ssh ends.
 *
 * The tmux part runs the host's real script against a real tmux on a private socket folder (TMUX_TMPDIR), whose
 * server already has `mouse on` — what a 3.8 server has whatever this Mac's tmux defaults to. A tmux client needs a
 * tty: `fixtures/pty-drive.py` gives it one. Skipped where tmux or python3 is missing (the CI runner); T236 checks
 * the same options as arguments everywhere.
 */

const SESSION_ID = '291c0de0-0000-4000-8000-000000000291'
const NAME = remoteTmuxSessionName(SESSION_ID)
const WHEEL_UP = '\u001b[<64;5;5M'
const CTRL_B = '\u0002'

function which(program: string): string | null {
    const found = spawnSync('/bin/sh', ['-c', `command -v ${program}`], { encoding: 'utf8' })
    return found.status === 0 && found.stdout.trim() ? found.stdout.trim() : null
}

const TMUX = which('tmux')
const PYTHON = which('python3')

interface Host {
    root: string
    env: Record<string, string>
    out: string
    tmux: (...args: string[]) => string
}

/** A host folder with a tmux server already running on our socket, `mouse on` as tmux 3.8 has it. */
function host(): Host {
    const root = mkdtempSync(join(tmpdir(), 't291-'))
    const home = join(root, 'home')
    const sockets = join(root, 'sockets')
    mkdirSync(home)
    mkdirSync(sockets)
    const env: Record<string, string> = {
        PATH: `${dirname(TMUX!)}:/usr/bin:/bin`,
        HOME: home,
        SHELL: '/bin/sh',
        TERM: 'xterm-256color',
        TMUX_TMPDIR: sockets,
        LANG: 'en_US.UTF-8'
    }
    const tmux = (...args: string[]): string =>
        spawnSync(TMUX!, ['-L', REMOTE_TMUX_SOCKET, ...args], { env, encoding: 'utf8' }).stdout.trim()
    tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'keep', 'sleep 600', ';', 'set-option', '-g', 'mouse', 'on')
    expect(tmux('show-options', '-gv', 'mouse')).toBe('on')
    return { root, env, out: join(root, 'pane.txt'), tmux }
}

/** Runs the host's script (as ssh would, minus ssh) in a tty, plays `steps`, returns each `run` step's output. */
function attach(h: Host, command: string, steps: Array<[string, unknown]>): string[] {
    const script = remoteInnerScript({ host: 'macmini', command }, SESSION_ID)
    const spec = join(h.root, 'spec.json')
    writeFileSync(spec, JSON.stringify({ argv: ['/bin/sh', '-c', script], env: h.env, steps: [['wait', 1.5], ...steps] }))
    const done = spawnSync(PYTHON!, [join(__dirname, 'fixtures', 'pty-drive.py'), spec], { encoding: 'utf8', timeout: 30_000 })
    expect(done.status, done.stderr).toBe(0)
    return JSON.parse(done.stdout) as string[]
}

const inMode = (): [string, unknown] => ['run', [TMUX, '-L', REMOTE_TMUX_SOCKET, 'display-message', '-p', '-t', `=${NAME}:`, '#{pane_in_mode}']]

/** The pane's program: everything it reads, made visible (`cat -v`), into a file. */
function catInto(h: Host, askMouse = false): string {
    const ask = askMouse ? `printf '\\033[?1000h\\033[?1006h'; ` : ''
    return `${ask}stty raw -echo; cat -uv > ${shQuote(h.out)}`
}

test.describe('T291 remote tmux pane never stuck in copy-mode', () => {
    test.skip(!TMUX || !PYTHON, 'needs tmux and python3')

    test('a wheel over a pane that did not ask for the mouse, and Ctrl-B [, leave the pane at the agent — the keys reach it', () => {
        const h = host()
        try {
            const [afterWheel, afterPrefix] = attach(h, catInto(h), [
                ['write', WHEEL_UP], inMode(),
                ['write', `${CTRL_B}[`], inMode(),
                ['write', 'hello\r'], ['wait', 0.5]
            ])
            expect(afterWheel).toBe('0')
            expect(afterPrefix).toBe('0')
            // Ctrl-B is the agent's (Claude Code's «run in background»): it arrives as a key, and so does what follows
            expect(readFileSync(h.out, 'utf8')).toContain('^B[hello')
            // our session's own options; the server's global stays what it was (another session is not touched)
            expect(h.tmux('show-options', '-t', `=${NAME}:`, '-v', 'mouse')).toBe('off')
            expect(h.tmux('show-options', '-t', `=${NAME}:`, '-v', 'prefix')).toBe('None')
            expect(h.tmux('show-options', '-gv', 'mouse')).toBe('on')
        } finally {
            h.tmux('kill-server')
            rmSync(h.root, { recursive: true, force: true })
        }
    })

    test('a pane that asks for the mouse still gets the wheel', () => {
        const h = host()
        try {
            const [mode] = attach(h, catInto(h, true), [['write', WHEEL_UP], inMode(), ['wait', 0.3]])
            expect(mode).toBe('0')
            expect(readFileSync(h.out, 'utf8')).toContain('^[[<64;5;5M')
        } finally {
            h.tmux('kill-server')
            rmSync(h.root, { recursive: true, force: true })
        }
    })

    test('a session already stuck in copy-mode is let go of when the app attaches again', () => {
        const h = host()
        try {
            h.tmux('new-session', '-d', '-s', NAME, `stty raw -echo; cat -uv > ${shQuote(h.out)}`, ';', 'copy-mode', '-t', `=${NAME}:`)
            expect(h.tmux('display-message', '-p', '-t', `=${NAME}:`, '#{pane_in_mode}')).toBe('1')
            const [mode] = attach(h, 'true', [inMode(), ['write', 'typed\r'], ['wait', 0.5]])
            expect(mode).toBe('0')
            expect(readFileSync(h.out, 'utf8')).toContain('typed')
        } finally {
            h.tmux('kill-server')
            rmSync(h.root, { recursive: true, force: true })
        }
    })
})

test.describe('T291 launcher', () => {
    test('when ssh ends, the app terminal stops reporting the mouse before the reconnect wait', () => {
        const box = sandbox({ sshFailures: 1 })
        try {
            const script = join(box.root, 'launcher.sh')
            writeFileSync(script, remoteLauncherScript({ host: 'macmini', command: 'exit 0' }, SESSION_ID), { mode: 0o700 })
            const run = spawnSync('/bin/sh', [script], { env: { PATH: `${box.bin}:/usr/bin:/bin`, HOME: box.home }, encoding: 'utf8', timeout: 20_000 })
            const off = '\u001b[?1000l\u001b[?1002l\u001b[?1003l\u001b[?1004l\u001b[?1006l\u001b[?1015l'
            const at = run.stdout.indexOf(off)
            expect(at).toBeGreaterThanOrEqual(0)
            expect(at).toBeLessThan(run.stdout.indexOf('Connection to macmini lost'))
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })
})
