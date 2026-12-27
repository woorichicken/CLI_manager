import { expect, test } from '@playwright/test'
import { removeTestPath } from '../runTemp'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import Module from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { ControlApiService, type ControlApiDeps, type SendInputInput } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { FOREGROUND_READ_MS, type ForegroundReader, readerOf, type TerminalReader } from '../../src/main/shellPrompt'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { REMOTE_TMUX_SOCKET } from '../../src/shared/remoteSession'
import { sandbox } from './fixtures/fake-ssh-host'

/**
 * T1482 — what reads the keys in a session's terminal, asked of the Mac it runs on, and what each sender does with the
 * answer: a checklist answer (T925), the Chat, a notice, and `/input` with requireAgent.
 */

type Row = [pid: number, ppid: number, pgid: number, argv: string]
const rows = (tpgid: number, ...list: Row[]) => list.map(([pid, ppid, pgid, argv]) => ({ pid, ppid, pgid, tpgid, startedAt: 0, command: argv.split(' ')[0], argv }))

const [LINE_EDITOR, COOKED, RAW] = ['lflags: -icanon isig', 'lflags: icanon isig', 'lflags: -icanon -isig']

test('T1482 the reader of a terminal, from its processes and its modes', () => {
    const NESTED: Row[] = [[10, 1, 10, '-zsh'], [11, 10, 11, '/bin/sh ./agent.sh']]
    const OWN_LINE: Row = [10, 1, 10, 'zsh -c python agent.py; exec "$SHELL" -l']
    const cases: Array<[string, ReturnType<typeof rows>, Array<TerminalReader | null>]> = [
        // at a line editor · with the terminal's own line editing · raw · when the modes could not be read
        ['a login shell', rows(10, [10, 1, 10, '-zsh']), ['prompt', 'shell', 'prompt', 'shell']],
        ['a shell with a background job', rows(10, [10, 1, 10, '/bin/zsh -l'], [11, 10, 11, 'node server.js']), ['prompt', 'shell', 'prompt', 'shell']],
        ['a program in the shell\'s own group', rows(10, [10, 1, 10, '-bash'], [11, 10, 10, 'agy']), ['prompt', 'shell', 'program', null]],
        ['a shell beside what an ended agent left running', rows(10, [10, 1, 10, '/bin/zsh -l'], [12, 1, 10, 'node mcp-server.js']), ['prompt', 'shell', 'prompt', 'shell']],
        ['a shell a script started', rows(12, ...NESTED, [12, 11, 12, 'zsh -i']), ['prompt', 'shell', 'prompt', 'shell']],
        ['such a shell with long options', rows(12, ...NESTED, [12, 11, 12, '/bin/bash --norc -i']), ['prompt', 'shell', 'prompt', 'shell']],
        ['a shell with a file of its own to read first', rows(12, [10, 1, 10, '-zsh'], [12, 10, 12, 'bash --rcfile /x/rc -i']), ['prompt', 'shell', 'prompt', 'shell']],
        ['a copy of the shell that waits for a program', rows(11, [10, 1, 10, '-zsh'], [11, 10, 11, '-zsh'], [12, 11, 11, 'agy']), ['prompt', 'program', 'program', null]]
    ]
    for (const [name, processes, readers] of cases) expect([LINE_EDITOR, COOKED, RAW, ''].map((modes) => readerOf(10, processes, modes)), name).toEqual(readers)
    const programs: Array<[string, ReturnType<typeof rows>]> = [
        ['an agent', rows(11, [10, 1, 10, '-zsh'], [11, 10, 11, 'claude'])],
        ['an agent of a script', rows(11, ...NESTED, [12, 11, 11, 'node /x/codex'])],
        ['the session\'s own command line, with its program', rows(10, OWN_LINE, [11, 10, 10, 'python agent.py'])],
        ['the session\'s own command line between two programs', rows(10, OWN_LINE)],
        ['a shell told to run a program', rows(12, [10, 1, 10, '-zsh'], [12, 10, 12, 'fish --command=agy'])],
        ['an agent fed by a command that is over', rows(12, [10, 1, 10, '-zsh'], [13, 10, 12, 'agy'])],
        ['a shell script', rows(11, [10, 1, 10, '-zsh'], [11, 10, 11, '/bin/bash build.sh'])]
    ]
    for (const [name, processes] of programs) for (const modes of [LINE_EDITOR, COOKED, RAW, '']) expect(readerOf(10, processes, modes), `${name}, ${modes}`).toBe('program')
    for (const [name, processes] of [['a front that is gone', rows(99, [10, 1, 10, '-zsh'])], ['a terminal that is gone', rows(11, [11, 1, 11, 'claude'])]] as const) expect(readerOf(10, processes, COOKED), name).toBeNull()
    const yash = rows(10, [10, 1, 10, '-yash'])
    expect([readerOf(10, yash, COOKED), readerOf(10, yash, COOKED, 'yash')], 'a login shell by a name of its own').toEqual(['program', 'shell'])
})

type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const loader = Module as unknown as { _load: Loader }
const load = loader._load
loader._load = function (request, parent, isMain) {
    if (request === 'node-pty') return {}
    if (request === 'electron') return { ipcMain: { handle: () => {}, on: () => {} }, BrowserWindow: { getAllWindows: () => [] } }
    return load.call(this, request, parent, isMain)
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
loader._load = load

const TMUX = spawnSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8', env: { PATH: `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin` } }).stdout.trim()

test('T1482 a real tmux on the host is asked about the pane in front', async () => {
    test.skip(!TMUX, 'no tmux here')
    const box = sandbox({ tmux: false })
    const sockets = fs.mkdtempSync('/tmp/t1482-')
    const saved = { TMUX_TMPDIR: process.env.TMUX_TMPDIR, PATH: process.env.PATH }
    // the fake host runs here: its tmux keeps its sockets in a folder of its own
    Object.assign(process.env, { TMUX_TMPDIR: sockets, PATH: `${path.dirname(TMUX)}:${process.env.PATH}` })
    const tmux = (...args: string[]): string => spawnSync(TMUX, ['-L', REMOTE_TMUX_SOCKET, '-f', '/dev/null', ...args], { encoding: 'utf8' }).stdout.trim()
    try {
        fs.symlinkSync(TMUX, path.join(box.bin, 'tmux'))
        const agent = path.join(box.root, 'claude')
        fs.writeFileSync(agent, "#!/usr/bin/env node\nprocess.stdin.once('data', () => process.exit(0))\n", { mode: 0o755 })
        const wrapper = path.join(box.root, 'wrapper.sh')
        fs.writeFileSync(wrapper, `#!/bin/sh\n${agent}\n/bin/bash --norc -i\n`, { mode: 0o755 })
        const remote = new RemoteTranscripts({ sessions: () => [], onConversation: () => {}, dir: path.join(box.root, 'copies'), sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'c') })
        const reads = (name: string): Promise<ForegroundReader | null> => remote.foregroundReader('fakehost', { tmux: { socket: REMOTE_TMUX_SOCKET, name } }, FOREGROUND_READ_MS)
        tmux('new-session', '-d', '-s', 'clim-direct', `${agent}; exec /bin/sh -l`)
        tmux('new-session', '-d', '-s', 'clim-wrapped', `${wrapper}; exec /bin/sh -l`)
        for (const name of ['clim-direct', 'clim-wrapped']) {
            await expect.poll(() => reads(name), { message: `${name}: its agent`, timeout: 15_000 }).toBe('program')
            tmux('send-keys', '-t', name, 'Enter')
            await expect.poll(() => reads(name), { message: `${name}: after it`, timeout: 15_000 }).toBe('shell')
        }
        const pid = Number(tmux('display-message', '-p', '-t', 'clim-direct', '#{pane_pid}'))
        expect(await remote.foregroundReader('fakehost', { pid }, FOREGROUND_READ_MS), 'by the shell\'s pid').toBe('shell')
        const here = new TerminalManager()
        ;(here as unknown as { terminals: Map<string, unknown> }).terminals.set('s', { pid })
        expect(await here.foregroundReader('s'), 'the same terminal, asked as one of this Mac').toBe('shell')
        expect(await reads('clim-none')).toBeNull()
        expect(await reads("x'; touch y"), 'a name that is no tmux name').toBeNull()
        fs.writeFileSync(path.join(box.root, 'ssh-hold'), '')
        const from = Date.now()
        expect(await reads('clim-direct'), 'a host that does not answer').toBeNull()
        expect(Date.now() - from).toBeLessThan(FOREGROUND_READ_MS + 1_500)
    } finally {
        tmux('kill-server')
        for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]
        else process.env[name] = value
        removeTestPath(sockets)
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})

/** A real bash on a pty of its own, its rc file first. */
async function realBash(rc: string) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't1482-'))
    // the name of an agent that no process list tells from another program; the folder comes first, and holds nothing real
    fs.copyFileSync(path.join(__dirname, 'fixtures/raw-agent.cjs'), path.join(home, 'agy'))
    fs.chmodSync(path.join(home, 'agy'), 0o755)
    fs.symlinkSync(process.execPath, path.join(home, 'node'))
    fs.writeFileSync(path.join(home, '.bashrc'), `PS1='READY> '\n${rc}\n`)
    const child = spawn('python3', ['-I', path.join(__dirname, 'fixtures/shell-pty.py'), '/bin/bash', '-i'], {
        env: { HOME: home, TERM: 'xterm-256color', BASH_SILENCE_DEPRECATION_WARNING: '1', PATH: `${home}:/usr/bin:/bin` }, stdio: ['pipe', 'pipe', 'inherit']
    })
    let out = ''
    child.stdout.setEncoding('utf8').on('data', (data: string) => (out += data))
    await expect.poll(() => /^\d+\n/.test(out)).toBe(true)
    const pid = Number(/^\d+/.exec(out)![0])
    const manager = new TerminalManager()
    ;(manager as unknown as { terminals: Map<string, unknown> }).terminals.set('s', { pid })
    return {
        reader: () => manager.foregroundReader('s'),
        front: () => manager.foregroundBotProcess('s', undefined),
        shown: () => out,
        write: (data: string): void => void child.stdin.write(data),
        groupOf: (name: string): string => spawnSync('/bin/sh', ['-c', `ps -o pgid=,args= -t "$(ps -o tty= -p ${pid} | tr -d ' ')" | grep "${name}" | grep -v grep`], { encoding: 'utf8' }).stdout.trim().split(/\s+/)[0],
        pid,
        close: async (): Promise<void> => {
            const closed = new Promise((resolve) => child.once('close', resolve))
            child.stdin.end()
            await closed
            fs.rmSync(home, { recursive: true, force: true })
        }
    }
}

test('T1482 in the group of a real shell: its prompt is the shell\'s beside a job, and an agent that reads there is a program', async () => {
    test.skip(process.platform !== 'darwin', 'the terminal modes were measured on macOS')
    const job = await realBash('set +m; /bin/sleep 30 &')
    try {
        await expect.poll(job.shown).toContain('READY> ')
        expect(job.groupOf('/bin/sleep 30'), 'the job is in the shell\'s group').toBe(String(job.pid))
        await expect.poll(job.reader).toBe('shell')
        expect(await job.front()).toEqual({ shellSince: expect.any(Number) })
    } finally {
        job.write('kill %1\r')
        await new Promise((done) => setTimeout(done, 200))
        await job.close()
    }
    const agent = await realBash('set +m; agy')
    try {
        await expect.poll(agent.shown).toContain('AGENT ')
        expect(agent.groupOf('agy'), 'the agent is in the shell\'s group').toBe(String(agent.pid))
        expect(await agent.reader()).toBe('program')
        expect(await agent.front(), 'not a shell; which program it is cannot be told').toBeNull()
        agent.write('bye\r')
        await expect.poll(agent.shown).toContain('READY> ')
        await expect.poll(agent.reader).toBe('shell')
        expect(await agent.front()).toEqual({ shellSince: expect.any(Number) })
    } finally {
        await agent.close()
    }
})

test('T1482 a host without tmux says that it cannot say', async () => {
    const box = sandbox({ tmux: false })
    const savedPath = process.env.PATH
    process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
    const remote = new RemoteTranscripts({ sessions: () => [], onConversation: () => {}, dir: path.join(box.root, 'copies'), sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'c') })
    try {
        expect(await remote.foregroundReader('fakehost', { tmux: { socket: REMOTE_TMUX_SOCKET, name: 'clim-x' } }, FOREGROUND_READ_MS)).toBe('unaskable')
    } finally {
        process.env.PATH = savedPath
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})

const RULE = '─'.repeat(98)
const IDLE = ['⏺ Ready', '', RULE, '❯ ', RULE, '  ⏵⏵ accept edits on']

/** The real typing path and the real Chat over one session of another Mac whose agent's input box is on screen. */
async function session(reader: ForegroundReader | null | Error | ((withinMs: number) => Promise<ForegroundReader | null>), whileAsked: { paint?: string[]; local?: { startsAfterMs: number }; codex?: true; beforeItIsAsked?: () => void; screenStops?: true; paintAfter?: string[] } = {}) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
    events.emit('created', 'a', 100, 30)
    const screen = (box: string): string[] => (whileAsked.codex ? ['• Done.', '', `› ${box || '\x1b[2mAsk Codex to do anything\x1b[0m'}`] : IDLE.map((row) => (row === '❯ ' ? `❯ ${box}` : row)))
    const paint = (box: string): void => void events.emit('output', 'a', `\x1b[2J\x1b[H${screen(box).join('\r\n')}`)
    const show = (rows: string[]): void => void events.emit('output', 'a', `\x1b[2J\x1b[H${rows.join('\r\n')}`)
    paint('')
    await mirror.flush('a')
    const writes: string[] = []
    let asked = 0
    const writeInput = (_id: string, data: string): true => {
        writes.push(data)
        paint(data === '\r' ? '' : data.replace(/\x1b\[20[01]~/g, ''))
        return true
    }
    const { local } = whileAsked
    const remote = local ? undefined : { host: 'mini', conversation: { agent: whileAsked.codex ? 'codex' : 'claude', id: 'c-1' } }
    const openedAt = Date.now()
    const isShell = (): boolean => local !== undefined && Date.now() - openedAt < local.startsAfterMs
    const withins: number[] = []
    const answer = async (_id: string, withinMs: number): Promise<ForegroundReader | null> => {
        asked++
        withins.push(withinMs)
        if (whileAsked.screenStops) mirror.flush = async () => false
        if (whileAsked.paint) {
            events.emit('output', 'a', `\x1b[2J\x1b[H${whileAsked.paint.join('\r\n')}`)
            await new Promise((done) => setTimeout(done, 50))
        }
        if (reader instanceof Error) throw reader
        if (typeof reader === 'function') return reader(withinMs)
        return local ? (isShell() ? 'shell' : 'program') : reader
    }
    const quiet = new Proxy({}, { get: () => () => false })
    const api = new ControlApiService({
        store: { get: (key: string) => (key === 'workspaces' ? [{ id: 'w', name: 'W', path: '/tmp/w', sessions: [{ id: 'a', name: 'A', remote }] }] : undefined), set: () => {} },
        terminals: { events, hasTerminal: () => (whileAsked.beforeItIsAsked?.(), true), hasChildProcess: () => true, attachedPty: () => null, writeInput,
            foregroundProgram: async () => (isShell() ? null : '42'), foregroundReader: answer,
            foregroundBotProcess: async () => (asked && whileAsked.paintAfter && show(whileAsked.paintAfter), local ? (isShell() ? { shellSince: openedAt } : '42:1') : null) },
        mirror, broadcast: () => {}, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet,
        remoteHosts: () => [], noteApiInput: () => {}, pendingAgent: () => undefined,
        remoteForegroundReader: answer
    } as unknown as ControlApiDeps)
    const chat = new ConversationService({
        session: () => ({ remoteHost: 'mini', name: 'A', cliToolName: whileAsked.codex ? 'codex' : 'claude', cliSessionId: 'c-1' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror, hasTerminal: () => true, writeInput, attachedPty: () => null, agentProcess: async () => 'remote', agentAgeSeconds: async () => null,
        type: (id: string, text: string, allowed: undefined, agent: string | undefined, options: object) => api.typeForChat(id, text, allowed, agent, options),
        onChange: () => {}
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    const input = (body: SendInputInput): Promise<unknown> => api.sendInput('a', { client: 't1482', ...body }).then((sent) => (sent.agentConfirmed === false ? { typed: true, note: sent.note } : 'typed'), (error) => ({ code: error.code, written: error.details?.written }))
    return { api, chat, input, writes, show, asks: () => asked, withins }
}
const REQUIRE_AGENT = { requireForeground: 'not-shell', holdFromShell: 'known' } as const

test('T1482 with a shell in front nothing is typed, and the sender is told', async () => {
    const it = await session('shell')
    expect(await it.chat.send('a', 'hello there')).toMatchObject({ status: 'rejected', reason: 'no_agent', message: expect.stringContaining('only a shell is in front') })
    expect(await it.input({ text: 'hello there', ...REQUIRE_AGENT })).toEqual({ code: 'no_foreground', written: false })
    for (const body of [{ keys: ['enter'] }, { text: '' }]) expect(await it.input({ ...body, ...REQUIRE_AGENT })).toEqual({ code: 'no_foreground', written: false })
    await new Promise((done) => setTimeout(done, 120))
    expect(await it.chat.deliverNotice('a', '[Notice] hello', 100)).toEqual({ status: 'waiting', reason: 'no_agent' })
    expect(it.writes).toEqual([])
})

test('T1482 with a program in front everything goes, asked once', async () => {
    for (const send of [
        (it: Awaited<ReturnType<typeof session>>) => it.chat.send('a', 'hello there'),
        (it: Awaited<ReturnType<typeof session>>) => it.input({ text: 'hello there', ...REQUIRE_AGENT })
    ]) {
        const it = await session('program')
        await send(it)
        expect(it.writes).toEqual(['hello there', '\r'])
        expect(it.asks()).toBe(1)
    }
})

for (const [name, reader] of [['no answer', null], ['a failed question', new Error('ssh')]] as const) {
    test(`T1482 ${name}: only the call that asked for an agent is refused, with its own reason`, async () => {
        const refused = await session(reader)
        expect(await refused.input({ text: 'hello there', ...REQUIRE_AGENT })).toEqual({ code: 'foreground_unknown', written: false })
        expect(refused.writes).toEqual([])
        const chat = await session(reader)
        expect(await chat.chat.send('a', 'hello there')).toEqual({ status: 'sent' })
        expect(chat.writes).toEqual(['hello there', '\r'])
    })
}

const MENU = ['⏺ Bash(rm -rf build)', '', RULE, ' Bash command', '   rm -rf build', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend']
const DRAFT = IDLE.map((row) => (row === '❯ ' ? '❯ half a thought' : row))
for (const [what, paint, code] of [['a question', MENU, 'awaiting_input'], ['a draft', DRAFT, 'input_busy']] as const) {
    test(`T1482 ${what} that comes up while the Mac is asked: nothing is typed`, async () => {
        const it = await session('program', { paint: [...paint] })
        expect(await it.input({ text: 'hello there', ...REQUIRE_AGENT })).toMatchObject({ code })
        expect(it.writes).toEqual([])
        const chat = await session('program', { paint: [...paint] })
        expect(await chat.chat.send('a', 'hello there')).toMatchObject({ status: 'rejected', reason: code })
        expect(chat.writes).toEqual([])
        const notice = await session('program', { paint: [...paint] })
        await new Promise((done) => setTimeout(done, 120))
        expect(await notice.chat.deliverNotice('a', '[Notice] hello', 100)).toMatchObject({ status: 'waiting', reason: code })
        expect(notice.writes).toEqual([])
    })
}

test('T1482 words written in a Codex of another Mac while it is asked are a draft too', async () => {
    const paint = ['• Done.', '', '› half a thought']
    const chat = await session('program', { codex: true, paint })
    expect(await chat.chat.send('a', 'hello there')).toMatchObject({ status: 'rejected', reason: 'input_busy' })
    const input = await session('program', { codex: true, paint })
    expect(await input.input({ text: 'hello there', ...REQUIRE_AGENT })).toMatchObject({ code: 'input_busy' })
    expect([chat.writes, input.writes]).toEqual([[], []])
})

test('T1482 what a working Codex prints between two rules is no draft', async () => {
    const it = await session('program', { codex: true, paint: [RULE, '  total 3 files', RULE, '• Working (6s • esc to interrupt)', '', '› '] })
    expect(await it.chat.send('a', 'hello there')).toEqual({ status: 'sent' })
    expect(it.writes).toEqual(['hello there', '\r'])
})

test('T1482 an Enter sends the words typed before it, also when they were drawn late', async () => {
    const it = await session('program', { paint: DRAFT })
    expect(await it.input({ text: '', ...REQUIRE_AGENT })).toBe('typed')
    expect(it.writes).toEqual(['\r'])
})

test('T1482 keys answer the question that was up when they were sent, and no other', async () => {
    const before = await session('program', { paint: MENU })
    before.show(MENU)
    expect(await before.input({ keys: ['enter'], ...REQUIRE_AGENT })).toBe('typed')
    expect(before.writes).toEqual(['\r'])
    const since = await session('program', { paint: MENU })
    expect(await since.input({ keys: ['enter'], ...REQUIRE_AGENT })).toMatchObject({ code: 'awaiting_input' })
    expect(since.writes).toEqual([])
})

test('T1482 a shell that is still starting its agent is waited for', async () => {
    const it = await session('program', { local: { startsAfterMs: 1_500 } })
    expect(await it.input({ text: 'hello there', ...REQUIRE_AGENT })).toBe('typed')
    expect(it.writes).toEqual(['hello there', '\r'])
})

test('T1482 a Mac that cannot say it: typed, and the caller is told it was not confirmed', async () => {
    const it = await session('unaskable')
    expect(await it.input({ text: 'hello there', ...REQUIRE_AGENT })).toEqual({ typed: true, note: expect.stringContaining('no tmux') })
    expect(it.writes).toEqual(['hello there', '\r'])
})

test('T1482 /input without requireAgent types into a shell as before, and asks nobody', async () => {
    const it = await session('shell')
    expect(await it.input({ text: 'ls' })).toBe('typed')
    expect(it.writes[0]).toBe('ls')
    expect(it.asks()).toBe(0)
})

/** A host behind an ssh that does `body`, and what it says within the time it is given. */
function hostBehind(body: string) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1482-'))
    fs.writeFileSync(path.join(dir, 'ssh'), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    const remote = new RemoteTranscripts({ sessions: () => [], onConversation: () => {}, dir: path.join(dir, 'copies'), sshBinary: path.join(dir, 'ssh'), controlDir: path.join(dir, 'c') })
    return { remote, close: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

test('T1482 requireAgent waits longer for a host whose login takes seconds', async () => {
    const { remote, close } = hostBehind(`sleep ${(FOREGROUND_READ_MS + 500) / 1_000}; echo there`)
    try {
        const run = (withinMs: number): Promise<Buffer | null> => (remote as unknown as { run(host: string, script: string, ended: undefined, withinMs: number): Promise<Buffer | null> }).run('mini', 'true', undefined, withinMs)
        const it = await session(async (withinMs) => ((await run(withinMs))?.toString().includes('there') ? 'program' : null))
        expect(await it.input({ text: 'hello there', ...REQUIRE_AGENT })).toBe('typed')
        expect([it.withins, it.writes]).toEqual([[10_000], ['hello there', '\r']])
    } finally {
        close()
    }
})

for (const [waitedMs, withinMs] of [[13_000, 7_000], [21_000, FOREGROUND_READ_MS]]) {
    test(`T1482 an input that waited ${waitedMs / 1_000} seconds first is answered within its caller's time`, async () => {
        const now = Date.now
        try {
            const it = await session('program', { beforeItIsAsked: () => void (Date.now = () => now() + waitedMs) })
            expect(await it.input({ text: 'hello there', ...REQUIRE_AGENT })).toBe('typed')
            expect(it.withins).toHaveLength(1)
            expect(it.withins[0]).toBeLessThanOrEqual(withinMs)
            expect(it.withins[0]).toBeGreaterThan(withinMs - 1_500)
        } finally {
            Date.now = now
        }
    })
}

test('T1482 a host that cannot be asked: refused, force types, and a shell is refused with force too', async () => {
    const { remote, close } = hostBehind('exit 255')
    try {
        const it = await session((withinMs) => remote.foregroundReader('mini', { pid: process.pid }, withinMs))
        const refusal = await it.api.sendInput('a', { client: 't1482', text: 'hello there', ...REQUIRE_AGENT }).catch((error) => error)
        expect(refusal).toMatchObject({ code: 'foreground_unknown', message: expect.stringContaining('force: true') })
        expect(it.writes).toEqual([])
        expect(await it.input({ text: 'hello there', force: true, ...REQUIRE_AGENT })).toEqual({ typed: true, note: expect.stringContaining('did not say') })
        expect(it.writes).toEqual(['hello there', '\r'])
    } finally {
        close()
    }
    const shell = await session('shell')
    expect(await shell.input({ text: 'hello there', force: true, ...REQUIRE_AGENT })).toEqual({ code: 'no_foreground', written: false })
    expect(shell.writes).toEqual([])
})

for (const [what, paint, code] of [['a question', MENU, 'awaiting_input'], ['a draft', DRAFT, 'input_busy']] as const) {
    test(`T1482 force is not for ${what} that comes up while the Mac is asked`, async () => {
        const since = await session(null, { paint: [...paint] })
        expect(await since.input({ text: 'hello there', force: true, ...REQUIRE_AGENT })).toMatchObject({ code })
        expect(since.writes).toEqual([])
        const before = await session(null, { paint: [...paint] })
        before.show([...paint])
        expect(await before.input({ text: 'hello there', force: true, ...REQUIRE_AGENT })).toMatchObject({ typed: true })
        expect(before.writes[0]).toBe('hello there')
    })
}

test('T1482 a login profile that prints as it goes does not make the time longer', async () => {
    const { remote, close } = hostBehind('echo loading; sleep 0.6; echo loading; sleep 0.6; echo loading; exec sleep 4')
    try {
        const from = Date.now()
        expect(await remote.foregroundReader('mini', { pid: process.pid }, 1_000)).toBeNull()
        expect(Date.now() - from).toBeLessThan(1_900)
    } finally {
        close()
    }
})

test('T1482 a screen that stops following its terminal while the Mac is asked: nothing is typed, and force types', async () => {
    for (const body of [{ text: 'hello there' }, { text: '' }, { keys: ['enter'] }]) {
        const it = await session('program', { screenStops: true })
        expect(await it.input({ ...body, ...REQUIRE_AGENT })).toEqual({ code: 'screen_behind', written: false })
        expect(it.writes).toEqual([])
    }
    const chat = await session('program', { screenStops: true })
    expect(await chat.chat.send('a', 'hello there')).toMatchObject({ status: 'rejected', reason: 'no_input_line' })
    const notice = await session('program', { screenStops: true })
    await new Promise((done) => setTimeout(done, 120))
    expect(await notice.chat.deliverNotice('a', '[Notice] hello', 100)).toEqual({ status: 'waiting', reason: 'screen_behind' })
    expect([chat.writes, notice.writes]).toEqual([[], []])
    const forced = await session('program', { screenStops: true })
    await forced.input({ text: 'hello there', force: true, ...REQUIRE_AGENT }).catch(() => undefined)
    expect(forced.writes).toEqual(['hello there', '\r'])
})

test('T1482 the screen has the last word: a question that comes up after the Mac has answered stops the words too', async () => {
    const it = await session('program', { local: { startsAfterMs: 0 }, paintAfter: MENU })
    expect(await it.input({ text: 'hello there', ...REQUIRE_AGENT })).toMatchObject({ code: 'awaiting_input' })
    expect(it.writes).toEqual([])
})
