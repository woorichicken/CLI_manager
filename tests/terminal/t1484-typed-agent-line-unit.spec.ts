import { expect, test } from '@playwright/test'
import { execFileSync, spawn } from 'child_process'
import fs from 'fs'
import Module from 'module'
import os from 'os'
import path from 'path'
import { ClaudeSessionSync } from '../../src/main/ClaudeSessionSync'
import { CLISessionTracker } from '../../src/main/CLISessionTracker'
import { multiplexerInFront, terminalReader, type TerminalReader } from '../../src/main/shellPrompt'

/**
 * T1484 — a line that starts with `claude` is a command only when a shell reads it: at a shell's
 * prompt it gets a session id, anywhere else it goes in as it was typed. The real tracker and TerminalManager; the
 * second half types into a real zsh and bash. node-pty and Electron are not loaded.
 */
type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
const { TerminalManager } = (() => {
    const key = require.resolve('../../src/main/TerminalManager')
    const previous = require.cache[key]
    delete require.cache[key]
    try {
        moduleWithLoad._load = function (request, parent, isMain) {
            if (request === 'node-pty') return {}
            if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
            return realLoad.call(this, request, parent, isMain)
        }
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
    } finally {
        moduleWithLoad._load = realLoad
        if (previous) require.cache[key] = previous
        else delete require.cache[key]
    }
})()

const ID = 's'
const WITH_ID = /^(.*) --session-id [0-9a-f-]{36}$/
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

type Kind = 'app' | 'daemon' | 'remote'
interface Pty { pid: number; write(data: string): void; owner?: string; writable?: boolean }

function terminal(kind: Kind, reader?: (pid: number) => Promise<TerminalReader>, write?: (data: string) => void, pid = 4242, inTmux: (pid: number) => Promise<boolean> = async () => false) {
    const tracker = new CLISessionTracker()
    tracker.setAliases({ cldy: 'claude --dangerously-skip-permissions', cc: 'claude', cx: 'codex' })
    const claude: string[] = []
    const codex: string[] = []
    tracker.onSessionDetected = (info) => claude.push(info.baseCommand)
    tracker.onCodexStarted = (_id, command) => codex.push(command)
    const tm = new TerminalManager(tracker, reader, inTmux)
    const inside = tm as unknown as { terminals: Map<string, Pty>; remotePtys: Map<string, unknown>; deliverOutput(id: string, data: string): void }
    const told: string[] = []
    inside.deliverOutput = (_id, data) => { told.push(data) }
    let out = ''
    const pty: Pty = { pid, write: (data) => { out += data; write?.(data) }, ...(kind === 'app' ? {} : { owner: 'daemon', writable: true }) }
    inside.terminals.set(ID, pty)
    if (kind === 'remote') inside.remotePtys.set(ID, { host: 'mini' })
    return {
        tm, tracker, pty, claude, codex, told,
        replace: (): void => { inside.terminals.set(ID, { pid: 4343, write: (data) => { out += `<other>${data}` } }) },
        type: (text: string): void => { for (const char of text) tm.writeInput(ID, char) },
        out: (): string => out
    }
}

const TO_AN_AGENT = ['claude is slow today, why?', 'fix it; claude can wait', 'claude 가 왜 느려', '이건 claude', 'cc please', 'codex is faster']

for (const kind of ['app', 'daemon', 'remote'] as const) {
    test(`a line that a program reads goes in as it was typed (${kind})`, async () => {
        const t = terminal(kind, async () => 'program')
        for (const line of TO_AN_AGENT) t.type(line + '\r')
        await sleep(30)
        expect(t.out()).toBe(TO_AN_AGENT.map((line) => line + '\r').join(''))
        expect([t.claude, t.codex]).toEqual([[], []])
    })
}

for (const kind of ['app', 'daemon'] as const) for (const command of ['claude', 'cldy', 'cd . && cldy --model opus']) {
    test(`at a shell's prompt it still gets a session id: ${command} (${kind})`, async () => {
        const t = terminal(kind, async () => 'prompt')
        t.type(command + '\r')
        await expect.poll(() => t.claude).toEqual([command])
        const [typed, again] = t.out().split('\x15')
        expect(typed).toBe(command)
        expect(WITH_ID.exec(again.replace(/\r$/, ''))?.[1]).toBe(command)
    })
}

test('at a shell\'s prompt Codex is seen to start, its line as typed', async () => {
    const t = terminal('app', async () => 'prompt')
    t.type('cx --full-auto\r')
    await expect.poll(() => t.codex).toEqual(['cx --full-auto'])
    expect(t.out()).toBe('cx --full-auto\r')
})

for (const { name, reader, typed, told } of [
    { name: 'first words in Korean', reader: 'prompt', typed: [...'codex 이거 고쳐줘'], told: 'codex 이거 고쳐줘' },
    { name: 'a folder with a Korean name', reader: 'prompt', typed: [...'cd ~/문서 && codex'], told: 'codex' },
    { name: 'completed with Tab', reader: 'prompt', typed: [...'cd pro', '\t', ...' && codex'], told: 'codex' },
    { name: 'after looking back in the history', reader: 'prompt', typed: ['\x1b[A', '\x1b[B', ...'codex'], told: 'codex' },
    { name: 'before the prompt is there', reader: 'shell', typed: [...'codex'], told: 'codex' }
] as const) {
    test(`Codex is seen to start whatever the app could follow of its line, and the line goes in as typed: ${name}`, async () => {
        const t = terminal('app', async () => reader)
        for (const data of typed) t.tm.writeInput(ID, data)
        t.tm.writeInput(ID, '\r')
        await expect.poll(() => t.codex).toEqual([told])
        expect(t.out()).toBe(typed.join('') + '\r')
        expect(t.claude).toEqual([])
    })
}

test('a link that cannot be saved does not hold the terminal up', async () => {
    for (const command of ['claude', 'codex']) {
        const t = terminal('app', async () => 'prompt')
        t.tracker.onSessionDetected = () => { throw new Error('ENOSPC') }
        t.tracker.onCodexStarted = () => { throw new Error('ENOSPC') }
        t.type(command + '\rhello\r')
        await expect.poll(() => t.out().endsWith('\rhello\r'), command).toBe(true)
        t.tm.writeInput(ID, '\x03')
        expect(t.out().endsWith('\rhello\r\x03'), command).toBe(true)
    }
})

for (const command of ['claude', 'cldy --model opus', 'codex'] as const) {
    test(`inside tmux a line the app saw whole is a shell's: ${command}`, async () => {
        const t = terminal('app', async () => 'program', undefined, 4242, async () => true)
        t.type(command + '\r')
        await expect.poll(() => [...t.claude, ...t.codex]).toEqual([command])
        if (command === 'codex') expect(t.out()).toBe('codex\r')
        else expect(WITH_ID.exec(t.out().split('\x15')[1].replace(/\r$/, ''))?.[1]).toBe(command)
    })
}

test('another Mac\'s terminal is not asked about: its line goes in as typed, at once', () => {
    const t = terminal('remote', async () => 'prompt')
    t.type('claude\r')
    expect(t.out()).toBe('claude\r')
})

test('what is typed while the answer is awaited goes in after the line, in order and once', async () => {
    let answer = (_: TerminalReader): void => {}
    const t = terminal('daemon', () => new Promise((resolve) => { answer = resolve }))
    t.type('claude\r')
    t.type('hello 안녕\r')
    t.tm.writeInput(ID, 'pasted text')
    t.tm.writeToTerminal(ID, '\x03')
    expect(t.out()).toBe('claude')
    answer('prompt')
    await expect.poll(() => t.claude).toEqual(['claude'])
    const [, again] = t.out().split('\x15')
    expect(again.slice(again.indexOf('\r'))).toBe('\rhello 안녕\rpasted text\x03')
    expect(WITH_ID.test(again.slice(0, again.indexOf('\r')))).toBe(true)
})

test('a line entered right behind another goes in as it was typed', async () => {
    let asked = 0
    const t = terminal('app', async () => { asked++; return 'prompt' })
    t.type('cldy\r')
    t.type('claude is slow today, why?\r')
    await expect.poll(() => t.out().endsWith('claude is slow today, why?\r')).toBe(true)
    expect(t.claude).toEqual(['cldy'])
    expect(asked).toBe(1)
})

for (const { name, typed, sent } of [
    { name: 'Hangul before it', typed: ['이', '건', ' ', ...'claude'], sent: '이건 claude' },
    { name: 'Hangul after it', typed: [...'claude ', '가', ' ', '왜'], sent: 'claude 가 왜' },
    { name: 'composed as one word', typed: ['이건 ', ...'claude'], sent: '이건 claude' },
    { name: 'pasted before it', typed: ['echo ', ...'claude'], sent: 'echo claude' },
    { name: 'completed with Tab', typed: [...'cd pro', '\t', ...'&& claude'], sent: 'cd pro\t&& claude' },
    { name: 'recalled with an arrow', typed: ['\x1b[A', ...'claude'], sent: '\x1b[Aclaude' },
    { name: 'a word erased', typed: [...'echo x', '\x17', ...'; claude'], sent: 'echo x\x17; claude' },
    { name: 'inside a paste of several lines', typed: ['\x1b[200~echo', '\r', ...'claude', '\r', '\x1b[201~'], sent: '\x1b[200~echo\rclaude\r\x1b[201~' }
]) {
    test(`a line the app did not follow whole is never typed again, at a shell's prompt either: ${name}`, async () => {
        const t = terminal('app', async () => 'prompt')
        for (const data of typed) t.tm.writeInput(ID, data)
        t.tm.writeInput(ID, '\r')
        await sleep(20)
        expect(t.out()).toBe(sent + '\r')
        expect(t.claude).toEqual([])
    })
}

for (const { name, before } of [
    { name: 'the line before was pasted with its Enter', before: ['ls -la\r'] },
    { name: 'the line was erased', before: ['half a paste', '\x15'] },
    { name: 'the line was given up', before: ['half a paste', '\x03'] },
    { name: 'the wheel turned', before: ['\x1b[<64;10;10M'] },
    { name: 'the terminal answered a question', before: ['\x1b[?1;2c', '\x1b[I'] }
]) {
    test(`the next line is followed again: ${name}`, async () => {
        const t = terminal('app', async () => 'prompt')
        for (const data of before) t.tm.writeInput(ID, data)
        await sleep(300)
        t.type('claude\r')
        await expect.poll(() => t.claude).toEqual(['claude'])
    })
}

test('a terminal replaced or cut off while the answer is awaited gets none of it', async () => {
    for (const how of ['replaced', 'cut off'] as const) {
        let answer = (_: TerminalReader): void => {}
        const t = terminal('daemon', () => new Promise((resolve) => { answer = resolve }))
        t.type('claude\rmore')
        if (how === 'replaced') t.replace()
        else t.pty.writable = false
        answer('prompt')
        await sleep(20)
        expect(t.out(), how).toBe('claude')
        expect(t.claude, how).toEqual([])
        expect(t.told.length, how).toBe(how === 'replaced' ? 0 : 1)
        t.type('x')
        expect(t.out(), how).toBe(how === 'replaced' ? 'claude<other>x' : 'claude')
    }
})

test('a line that starts no agent is written at once, without asking', () => {
    const t = terminal('app', () => { throw new Error('asked') })
    t.type('why is claude slow\rclaude mcp list\rls\r')
    expect(t.out()).toBe('why is claude slow\rclaude mcp list\rls\r')
})

const AS_CLDY = 'claude --dangerously-skip-permissions'
interface Found { argv?: string; startedAt?: number; saved?: string; parent?: number }

/** The Claude the registry shows under this terminal's shell, or under another program, and the command saved for it. */
async function foundClaude(t: ReturnType<typeof terminal>, { argv = 'claude', startedAt = Date.now() + 1_200, saved, parent = 4242 }: Found = {}): Promise<string[]> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1484-'))
    try {
        fs.mkdirSync(path.join(dir, 'sessions'))
        fs.writeFileSync(path.join(dir, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'found', startedAt, kind: 'interactive', entrypoint: 'cli' }))
        const commands: string[] = []
        await new ClaudeSessionSync({
            configDir: () => dir,
            ptyPids: () => new Map([[4242, ID]]),
            processes: async () => new Map([[process.pid, { ppid: parent, argv }], [4242, { ppid: 1, argv: '-zsh' }], [999, { ppid: 1, argv: '-zsh' }]]),
            onConversation: (id, _conversation, found) => commands.push(t.tracker.commandOfFoundClaude(id, found, saved))
        }).tick()
        return commands
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
}

const enter = async (t: ReturnType<typeof terminal>, ...typed: string[]): Promise<void> => {
    for (const data of [...typed, '\r']) t.tm.writeInput(ID, data)
    await expect.poll(() => t.out().endsWith(typed.join('') + '\r')).toBe(true)
    await sleep(20)
}

for (const { name, reader, typed, argv, command } of [
    { name: 'typed before the prompt was there', reader: 'shell', typed: [...'cldy --model opus'], argv: `${AS_CLDY} --model opus`, command: 'cldy --model opus' },
    { name: 'typed while a program ran', reader: 'program', typed: [...'cldy --model opus'], argv: `/opt/homebrew/bin/${AS_CLDY} --model opus`, command: 'cldy --model opus' },
    { name: 'run by Node', reader: 'program', typed: [...'cldy'], argv: `node /x/@anthropic-ai/claude-code/cli.js --dangerously-skip-permissions`, command: 'cldy' },
    { name: 'pasted whole', reader: 'prompt', typed: ['cldy'], argv: AS_CLDY, command: 'cldy' },
    { name: 'pasted with its first words, which are left out', reader: 'prompt', typed: ['cldy --model opus "fix the login"'], argv: `${AS_CLDY} --model opus fix the login`, command: 'cldy --model opus' },
    { name: 'first words in Korean, left out', reader: 'prompt', typed: [...'cldy --model opus ', '로그인', ' ', '고쳐줘'], argv: `${AS_CLDY} --model opus 로그인 고쳐줘`, command: 'cldy --model opus' },
    { name: 'a folder of the home', reader: 'prompt', typed: ['cldy --add-dir ~/w'], argv: `${AS_CLDY} --add-dir ${os.homedir()}/w`, command: 'cldy --add-dir ~/w' }
] as const) {
    test(`a Claude found without an id of ours is opened again as it was started: ${name}`, async () => {
        const t = terminal('app', async () => reader)
        await enter(t, ...typed)
        expect(t.out()).toBe(typed.join('') + '\r')
        expect(await foundClaude(t, { argv, saved: 'claude --model haiku' })).toEqual([command])
    })
}

for (const reader of ['program', 'shell', 'prompt'] as const) {
    test(`a found Claude is remembered by its own line: ${reader}`, async () => {
        const t = terminal('app', async () => reader)
        await enter(t, 'git pull')
        if (reader === 'prompt') await enter(t, 'claude')
        else await enter(t, ...'claude')
        expect(await foundClaude(t, { argv: 'claude', saved: 'cldy' })).toEqual(['claude'])
    })
}

test('what the session had saved stays while it is what runs: the same process, or its very words', async () => {
    const t = terminal('app', async () => 'prompt')
    const commandOf = (saved: string, argv: string, sameProcess = false): string => t.tracker.commandOfFoundClaude(ID, { startedAt: Date.now(), argv, sameProcess }, saved)
    expect(commandOf('cd /w && cldy --model $M', 'claude', true), 'changed inside Claude').toBe('cd /w && cldy --model $M')
    expect(commandOf('cd /w && cldy', `${AS_CLDY} --resume 00000000-0000-4000-8000-000000001484`), 'typed by a restart').toBe('cd /w && cldy')
    expect(commandOf('cldy', `${AS_CLDY} --session-id 00000000-0000-4000-8000-000000001484 fix the login`), 'its first words given with it').toBe('cldy')
    expect(commandOf('claude', AS_CLDY)).toBe('claude')
    expect(commandOf('cldy', 'claude')).toBe('claude')
    expect(commandOf('cldy --model opus', `${AS_CLDY} --model opus-4`)).toBe('claude')
})

for (const { name, before, reader } of [
    { name: 'a program in front', before: '', reader: 'program' },
    { name: 'a busy shell', before: '\x1b[A', reader: 'shell' }
] as const) for (const [index, said] of ['claude is slow today, why?', 'fix it; claude can wait', 'claude 가 왜 느려', 'fix it; claude'].entries()) {
    test(`only a line with the words Claude was given is remembered as its command: ${name}, ${index + 1}`, async () => {
        const t = terminal('app', async () => reader)
        if (before) {
            await enter(t, before)
            await sleep(300)
        }
        await enter(t, ...said)
        await enter(t, '\x1b[A')
        expect(await foundClaude(t)).toEqual(['claude'])
        expect(await foundClaude(t, { parent: 999 }), 'one in another terminal of the same folder').toEqual([])
    })
}

/** The command saved for a Claude that comes up after this line with these words: pasted at the prompt, or typed by hand ahead of it. */
async function kept(line: string, argv: string, how: 'pasted' | 'typed' = 'pasted'): Promise<string> {
    const t = terminal('app', async () => (how === 'pasted' ? 'prompt' : 'shell'))
    await enter(t, ...(how === 'pasted' ? [line] : line))
    return (await foundClaude(t, { argv }))[0]
}

test('of a line the app did not see typed only the last command is kept', async () => {
    for (const line of [
        'make setup && claude', 'make setup; claude', 'echo one | cat && claude', 'make one && make two && claude', `cd ${os.homedir()}/문서 && claude`,
        'export A=1 && claude', 'A=1 claude', 'env A=1 claude', 'set -x A 1; claude', '$env.A = 1; claude'
    ]) expect(await kept(line, 'claude'), line).toBe('claude')
})

test('of its options only those the app knows are kept', async () => {
    for (const [line, given] of [
        [`claude --mcp-config '{"key":"made-up"}'`, '--mcp-config {"key":"made-up"}'], ['claude --mcp-config=/w/mcp.json', '--mcp-config=/w/mcp.json'], [`claude --settings '{"env":{"A":"made-up"}}'`, '--settings {"env":{"A":"made-up"}}'],
        [`claude --agents '{"a":{"prompt":"made-up"}}'`, '--agents {"a":{"prompt":"made-up"}}'], ['claude --append-system-prompt "made-up words"', '--append-system-prompt made-up words'], ['claude --api-key made-up', '--api-key made-up'],
        ['claude --allowedTools "Bash(mysql -pmade-up)"', '--allowedTools Bash(mysql -pmade-up)'], ['claude --disallowed-tools=Bash', '--disallowed-tools=Bash'], ['claude --tools Read "it is made-up"', '--tools Read it is made-up'],
        ['claude --file made-up', '--file made-up'], ['claude --betas made-up', '--betas made-up'], ['claude --add-dir=made-up', '--add-dir=made-up'], ['claude --add-dir "it is made-up"', '--add-dir it is made-up'], ['claude < notes.txt', '']
    ]) expect(await kept(line, `claude ${given}`.trim()), line).toBe('claude')
    for (const [line, given, command] of [
        ['cldy --add-dir /w "the db is made-up"', '--add-dir /w the db is made-up', 'cldy --add-dir /w'], ['cldy --add-dir /w ../api made-up --model opus', '--add-dir /w ../api made-up --model opus', 'claude'], ['cldy --add-dir /w ../api made-up', '--add-dir /w ../api made-up', 'cldy --add-dir /w ../api'],
        ['cldy --add-dir /w --permission-mode plan', '--add-dir /w --permission-mode plan', 'cldy --add-dir /w --permission-mode plan'], ['cldy --add-dir=/w', '--add-dir=/w', 'cldy --add-dir=/w']
    ]) expect(await kept(line, `${AS_CLDY} ${given}`), line).toBe(command)
})

test('a line typed by hand to a shell is kept whole', async () => {
    expect(await kept('export A=1 && cldy', AS_CLDY, 'typed')).toBe('export A=1 && cldy')
    expect(await kept('cd /w && cldy --model opus', `${AS_CLDY} --model opus`, 'typed')).toBe('cd /w && cldy --model opus')
})

test('Ctrl+L before the command, or inside it, leaves the line followed: it gets its id', async () => {
    for (const typed of [['\x0c', ...'cldy --model opus'], [...'cldy --mod', '\x0c', ...'el opus']]) {
        const t = terminal('app', async () => 'prompt')
        for (const data of typed) t.tm.writeInput(ID, data)
        t.tm.writeInput(ID, '\r')
        await expect.poll(() => t.claude).toEqual(['cldy --model opus'])
        expect(WITH_ID.exec(t.out().split('\x15')[1].replace(/\r$/, ''))?.[1]).toBe('cldy --model opus')
    }
})

for (const { name, before, after } of [
    { name: 'a word erased with Option', before: ['l', 's', '\x1b\x7f'], after: [] },
    { name: 'looked back in the history', before: ['\x1b[A', '\x1b[B'], after: [] },
    { name: 'a job suspended', before: ['\x1a'], after: [] },
    { name: 'Tab at the end', before: [], after: ['\t'] }
] as const) {
    test(`the alias and options are kept though another key was pressed, and the line goes in as typed: ${name}`, async () => {
        const t = terminal('app', async () => 'prompt')
        const typed = [...before, ...'cldy --model opus', ...after]
        for (const data of typed) t.tm.writeInput(ID, data)
        t.tm.writeInput(ID, '\r')
        await expect.poll(() => t.out()).toBe(typed.join('') + '\r')
        await sleep(20)
        expect(await foundClaude(t, { argv: `${AS_CLDY} --model opus` })).toEqual(['cldy --model opus'])
    })
}

test('a line a key completed or changed inside is kept only when what ran is what the app saw', async () => {
    for (const { typed, given } of [
        { typed: [...'cldy --add-dir ~/문서/앱', '\t'], given: `--add-dir ${os.homedir()}/문서/앱이름/` },
        { typed: [...'cldy --model opus', '\x17', ...'sonnet'], given: '--model sonnet' },
        { typed: [...'cldy --model op'], given: '--model opus' }
    ]) {
        const t = terminal('app', async () => 'program')
        await enter(t, ...typed)
        expect(await foundClaude(t, { argv: `${AS_CLDY} ${given}`, saved: 'cldy --model haiku' }), typed.join('')).toEqual(['claude'])
    }
})

test('the commands before Claude are kept from the last line entered only', async () => {
    const t = terminal('app', async () => 'shell')
    await enter(t, ...'nvm use 99 && claude')
    const itsClaude = Date.now()
    await sleep(20)
    await enter(t, '\x1b[A', '\x7f')
    expect(await foundClaude(t)).toEqual(['claude'])
    expect(await foundClaude(t, { startedAt: itsClaude }), 'the Claude that was up before that Enter').toEqual(['nvm use 99 && claude'])
})

for (const { argv, reader } of [
    ...['/bin/bash --norc -i', '/bin/bash --rcfile /w/rc -i', 'bash --init-file /w/rc', '/bin/bash -O extglob -i', '/bin/zsh -f -o extendedglob -i', '/bin/zsh -fio nocorrect', '/bin/zsh -focorrect -i', '/bin/zsh --emulate sh -f -i', '/bin/zsh -f +o nomatch', '-zsh', '/bin/bash --login'].map((argv) => ({ argv, reader: 'prompt' })),
    ...['/bin/sh /w/launcher.sh', '/bin/bash --norc /w/run.sh', '/bin/bash --rcfile /w/rc /w/run.sh', '/bin/zsh -o extendedglob /w/run.sh', '/bin/bash -lic claude', '/bin/zsh -c claude', 'fish --command claude', 'bash -o vi -c claude', 'vim notes'].map((argv) => ({ argv, reader: 'program' }))
]) {
    test(`a shell is told by its options, a script or a command given to it is not one: ${argv}`, async () => {
        const run = async (_file: string, [, script]: string[]): Promise<string> => {
            const mark = /echo "(\S+) modes"/.exec(script)![1]
            return `${mark} 4242 zsh\n 4242 1 4242 4242 Thu Dec 25 10:00:00 2026 ${argv}\n${mark} modes\nlflags: -icanon isig iexten -echo\n${mark} end\n`
        }
        expect(await terminalReader(4242, run)).toBe(reader)
    })
}

type Front = Awaited<ReturnType<InstanceType<typeof TerminalManager>['foregroundAgent']>>
const front = (kind: Front['kind'], argv = '', startedAt = Date.now()): Front => ({ kind, runningId: null, startedAt, pid: 9, argv })

test('Codex typed ahead, while a program runs, is told of once it is in front', async () => {
    for (const [line, argv, command] of [
        ['codex', '/opt/homebrew/bin/codex', 'codex'], ['cx --full-auto', 'node /opt/homebrew/bin/codex --full-auto', 'cx --full-auto'], ['codex 이거 고쳐줘', '/x/codex 이거 고쳐줘', 'codex 이거 고쳐줘'],
        ['git reset --hard && codex -C ~/w "fix it"', `/x/codex-aarch64-apple-darwin -C ${os.homedir()}/w fix it`, 'codex -C ~/w "fix it"']
    ]) {
        const t = terminal('app', async () => 'program')
        let now = front('other', '/bin/sleep 1')
        t.tm.foregroundAgent = async () => now
        t.type(line + '\r')
        await expect.poll(() => t.out()).toBe(line + '\r')
        await sleep(400)
        expect(t.codex, line).toEqual([])
        now = front('codex', argv)
        await expect.poll(() => t.codex, line).toEqual([command])
        await sleep(600)
        expect(t.codex, line).toEqual([command])
    }
})

test('a Codex is told of only when the line entered started it', async () => {
    for (const { name, line, seen } of [
        { name: 'one up before the line', line: 'codex', seen: () => front('codex', '/x/codex', Date.now() - 60_000) },
        { name: 'one given other words', line: 'codex is faster', seen: () => front('codex', '/x/codex') },
        { name: 'another agent in front first', line: 'codex', seen: (look: number) => (look === 0 ? front('claude', 'claude') : front('codex', '/x/codex')) },
        { name: 'the prompt in front first', line: 'codex', seen: (look: number) => (look < 2 ? front('shell', '-zsh') : front('codex', '/x/codex')) }
    ]) {
        let asked = 0
        const t = terminal('app', async () => (asked++ === 0 ? 'program' : 'prompt'))
        let look = 0
        t.tm.foregroundAgent = async () => seen(look++)
        t.type(line + '\r')
        await sleep(2_200)
        expect(t.codex, name).toEqual([])
        expect(t.out(), name).toBe(line + '\r')
    }
})

test('an answer that does not come holds the Enter and Ctrl+C for a moment only', async () => {
    for (const which of ['reader', 'multiplexer'] as const) {
        const never = new Promise<never>(() => {})
        const t = terminal('app', () => (which === 'reader' ? never : Promise.resolve('program')), undefined, 4242, () => never)
        t.type('claude\r')
        t.tm.writeInput(ID, '\x03')
        await sleep(1_000)
        expect(t.out(), which).toBe('claude')
        await expect.poll(() => t.out(), which).toBe('claude\r\x03')
        expect(t.claude, which).toEqual([])
    }
})

test('a line a prompt was drawn in tells of Codex only once one is in front', async () => {
    for (const { typed, seen, told } of [
        { typed: ['which ', 'codex'], seen: () => front('shell', '-zsh'), told: [] },
        { typed: ['jj', 'codex --full-auto'], seen: () => front('codex', '/x/codex --full-auto'), told: ['codex --full-auto'] }
    ]) {
        const t = terminal('app', async () => 'prompt')
        t.tm.foregroundAgent = async () => seen()
        t.type(typed[0])
        t.tracker.noteOutput(ID, '\x1b[?2004h')
        t.type(typed[1] + '\r')
        await sleep(1_200)
        expect(t.codex, typed.join('')).toEqual(told)
        expect(t.out(), typed.join('')).toBe(typed.join('') + '\r')
    }
})

/** As the app starting anew: the daemon hands the running shell over. */
async function takeOver(t: ReturnType<typeof terminal>): Promise<void> {
    const pty = { ...t.pty, gen: 1, onData: () => ({ dispose: () => {} }), onExit: () => ({ dispose: () => {} }), confirmAttached: () => {} }
    const inside = t.tm as unknown as { daemon: unknown; adoptFromDaemon(id: string): Promise<boolean> }
    inside.daemon = { attach: async () => ({ pty, attach: { snapshot: '', cols: 80, rows: 24 } }) }
    expect(await inside.adoptFromDaemon(ID)).toBe(true)
}

test('the first line of a terminal taken over from the daemon counts as not seen whole', async () => {
    const t = terminal('daemon', async () => 'prompt')
    let look = front('shell', '-zsh')
    t.tm.foregroundAgent = async () => look
    await takeOver(t)
    await enter(t, ...'claude')
    expect([t.out(), t.claude]).toEqual(['claude\r', []])
    expect(await foundClaude(t)).toEqual(['claude'])

    await sleep(300)
    await takeOver(t)
    await enter(t, ...'codex')
    await sleep(1_200)
    expect(t.codex, 'none came up').toEqual([])
    await takeOver(t)
    look = front('codex', '/x/codex')
    await enter(t, ...'codex')
    await expect.poll(() => t.codex, 'one that did start').toEqual(['codex'])

    await sleep(300)
    t.type('claude\r')
    await expect.poll(() => t.claude, 'the line after it').toEqual(['claude'])
})

const COMPLETED = { typed: [...'codex -C pro', '\t'], argv: '/x/codex -C projects/' }
const ERASED = { typed: [...'codex --yolo 작업', '\x17'], argv: '/x/codex --yolo' }

test('a line edited by a key the app does not follow tells of the Codex it started, by its name alone', async () => {
    for (const { typed, argv } of [COMPLETED, ERASED, { ...ERASED, argv: '/x/codex' }, { ...COMPLETED, argv: 'node /x/bin/codex.js -C projects/' }, { ...COMPLETED, argv: '/x/codex-darwin-arm64 -C projects/' }]) for (const how of ['taken over', 'typed ahead'] as const) {
        const t = terminal('daemon', async () => (how === 'taken over' ? 'prompt' : 'program'))
        let look = front('other', '/bin/sleep 1')
        t.tm.foregroundAgent = async () => look
        if (how === 'taken over') await takeOver(t)
        await enter(t, ...typed)
        await sleep(400)
        expect(t.codex, `${how}: ${argv}`).toEqual([])
        look = front('codex', argv)
        await expect.poll(() => t.codex, `${how}: ${argv}`).toEqual(['codex'])
        await sleep(600)
        expect([t.codex, t.out()], `${how}: ${argv}`).toEqual([['codex'], typed.join('') + '\r'])
    }
})

test('such a line tells of nothing when no Codex came up after it in its own terminal', async () => {
    for (const { name, look } of [
        { name: 'one that was there before', look: () => front('codex', '/x/codex', Date.now() - 60_000) },
        { name: 'Claude', look: () => front('claude', 'claude') },
        { name: 'one without a conversation', look: () => front('codex', '/x/codex exec fix it') },
        { name: 'one without a conversation, run by Node', look: () => front('codex', 'node /x/bin/codex.js -C /w exec fix it') },
        { name: 'one that signs in', look: () => front('codex', '/x/codex-aarch64-apple-darwin login') },
        { name: 'the prompt again', look: () => front('shell', '-zsh') }
    ]) {
        const t = terminal('daemon', async () => 'prompt')
        t.tm.foregroundAgent = async () => look()
        await takeOver(t)
        await enter(t, ...COMPLETED.typed)
        await sleep(1_500)
        expect(t.codex, name).toEqual([])
    }
})

test('a Codex is told of once', async () => {
    let reader: TerminalReader = 'program'
    const t = terminal('app', async () => reader)
    t.tm.foregroundAgent = async () => (reader === 'program' ? front('other', 'vim') : front('codex', '/x/codex'))
    t.type('codex\r')
    await sleep(300)
    reader = 'prompt'
    t.type('codex\r')
    await expect.poll(() => t.codex).toEqual(['codex'])
    await sleep(1_200)
    expect(t.codex).toEqual(['codex'])
})

test('a line that got an id replaces what was remembered before it', async () => {
    let reader: TerminalReader = 'shell'
    const t = terminal('app', async () => reader)
    await enter(t, ...'cldy')
    expect(await foundClaude(t, { argv: AS_CLDY })).toEqual(['cldy'])
    reader = 'prompt'
    await sleep(300)
    t.type('claude --model opus\r')
    await expect.poll(() => t.claude).toEqual(['claude --model opus'])
    expect(await foundClaude(t, { argv: AS_CLDY, saved: 'claude --model opus' })).toEqual(['claude'])
})

test('of the lines entered, the one whose words the Claude was given is its command, and only one from before it', async () => {
    const t = terminal('app', async () => 'program')
    await enter(t, ...'claude --model opus')
    await enter(t, ...'cldy')
    expect(await foundClaude(t, { argv: 'claude --model opus' })).toEqual(['claude --model opus'])
    expect(await foundClaude(t, { argv: AS_CLDY })).toEqual(['cldy'])
    expect(await foundClaude(t, { argv: AS_CLDY, startedAt: Date.now() - 60_000 })).toEqual(['claude'])
    expect(await foundClaude(t, { argv: AS_CLDY, startedAt: 0 }), 'its start not known').toEqual(['claude'])
})

test.describe('with a real shell', () => {
    test.skip(process.platform !== 'darwin', 'the terminal modes were measured on macOS')
    const AGENT = path.join(__dirname, 'fixtures/raw-agent.cjs')

    /** zsh and bash of the system; fish and nu, which macOS has not, from T1484_FISH and T1484_NU (their official releases). */
    const SHELLS = {
        zsh: { file: '/bin/zsh', rc: '.zshrc', setup: "PS1='READY> '\nalias cldy='claude --yolo'\nslow() { x=$(sleep 0.6); }\n", group: '( claude; echo done )' },
        bash: { file: '/bin/bash', rc: '.bashrc', setup: "PS1='READY> '\nalias cldy='claude --yolo'\nslow() { x=$(sleep 0.6); }\n", group: '( claude; echo done )' },
        fish: { file: process.env.T1484_FISH, rc: '.config/fish/config.fish', setup: "function fish_prompt; echo -n 'READY> '; end\nalias cldy='claude --yolo'\nfunction slow; set x (sleep 0.6); end\n", group: 'begin; claude; echo done; end' },
        nu: { file: process.env.T1484_NU, rc: '.config/nushell/config.nu', setup: "$env.config.show_banner = false\n$env.PROMPT_COMMAND = {|| 'READY' }\n$env.PROMPT_INDICATOR = '> '\nalias cldy = claude --yolo\ndef slow [] { sleep 600ms }\n", group: '(claude; print done)' }
    }
    type ShellName = keyof typeof SHELLS

    async function realShell(name: ShellName, rc = '', options: readonly string[] = ['-i']) {
        const { file, rc: rcFile, setup } = SHELLS[name]
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 't1484-'))
        const bin = path.join(home, 'bin')
        fs.mkdirSync(bin)
        fs.symlinkSync(process.execPath, path.join(bin, 'node'))
        for (const agent of ['claude', 'codex']) {
            fs.copyFileSync(AGENT, path.join(bin, agent))
            fs.chmodSync(path.join(bin, agent), 0o755)
        }
        fs.writeFileSync(path.join(home, 'launcher.sh'), 'claude; read x\n')
        fs.mkdirSync(path.dirname(path.join(home, rcFile)), { recursive: true })
        fs.writeFileSync(path.join(home, rcFile), `${setup}${rc}\n`)
        // No login shell (path_helper would put Homebrew first) and no folder that may hold a real agent.
        const system = ['/usr/bin', '/bin']
        const PATH = [bin, ...system].join(':')
        for (const agent of ['claude', 'codex']) expect(system.some((dir) => fs.existsSync(path.join(dir, agent)))).toBe(false)
        const child = spawn('python3', ['-I', path.join(__dirname, 'fixtures/shell-pty.py'), file!, ...options], {
            cwd: home,
            env: { HOME: home, SCREENDIR: home, ZDOTDIR: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.data'), TERM: 'xterm-256color', LANG: 'en_US.UTF-8', BASH_SILENCE_DEPRECATION_WARNING: '1', PATH },
            stdio: ['pipe', 'pipe', 'inherit']
        })
        let out = ''
        const output = { heard: (_data: string): void => {} }
        child.stdout.setEncoding('utf8').on('data', (data: string) => {
            out += data
            output.heard(data)
            // fish and nu ask the terminal what it is, and where the cursor is, before they show a prompt
            if (/\x1b\[0?c/.test(data)) child.stdin.write('\x1b[?1;2c')
            if (data.includes('\x1b[6n')) child.stdin.write('\x1b[1;1R')
        })
        await expect.poll(() => /^\d+\n/.test(out)).toBe(true)
        return {
            pid: Number(/^\d+/.exec(out)![0]),
            home,
            output,
            write: (data: string): void => { child.stdin.write(data) },
            prompts: (): number => out.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').split('READY> ').length - 1,
            agent: (): Array<{ args?: string[]; pid?: number; cwd?: string; line?: string }> => [...out.matchAll(/AGENT (\{.*\})/g)].map((match) => JSON.parse(match[1])),
            close: async (): Promise<void> => {
                const closed = new Promise((resolve) => child.once('close', resolve))
                child.stdin.end()
                await closed
                fs.rmSync(home, { recursive: true, force: true })
            }
        }
    }

    test('tmux in front is told from the shell and from an agent', async () => {
        const tmux = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux'].find((file) => fs.existsSync(file))
        test.skip(!tmux, 'no tmux on this Mac')
        const socket = `t1484-${process.pid}`
        const s = await realShell('zsh')
        try {
            await expect.poll(() => terminalReader(s.pid)).toBe('prompt')
            expect(await multiplexerInFront(s.pid)).toBe(false)
            s.write(`${tmux} -L ${socket} -f /dev/null new-session /bin/sh\r`)
            await expect.poll(() => multiplexerInFront(s.pid)).toBe(true)
            expect(await terminalReader(s.pid)).toBe('program')
            s.write('exit\r')
            await expect.poll(() => terminalReader(s.pid)).toBe('prompt')
            s.write('claude\r')
            await expect.poll(() => s.agent().length).toBe(1)
            expect(await multiplexerInFront(s.pid)).toBe(false)
        } finally {
            try { execFileSync(tmux!, ['-L', socket, 'kill-server'], { stdio: 'ignore' }) } catch { /* ended with its only session */ }
            await s.close()
        }
    })

    test('a shell started with options is seen at its prompt, and Codex typed ahead in it is found', async () => {
        const shells = [['bash', ['--norc', '-i']], ['bash', ['--rcfile', '.bashrc', '-i']], ['zsh', ['-o', 'extendedglob', '-i']]] as const
        await Promise.all(shells.map(async ([name, options]) => {
            const s = await realShell(name, '', options)
            try {
                await expect.poll(() => terminalReader(s.pid), options.join(' ')).toBe('prompt')
                const t = terminal('app', undefined, s.write, s.pid)
                t.type('/bin/sleep 1.2\r')
                await sleep(600)
                t.type('codex --full-auto\r')
                await expect.poll(() => s.agent()[0]?.args, options.join(' ')).toEqual(['--full-auto'])
                await expect.poll(() => t.codex, { message: options.join(' '), timeout: 15_000 }).toEqual(['codex --full-auto'])
            } finally {
                await s.close()
            }
        }))
    })

    test('screen in front is told too, and a line typed in it gets its id as in tmux', async () => {
        const s = await realShell('zsh')
        try {
            await expect.poll(() => terminalReader(s.pid)).toBe('prompt')
            s.write('/usr/bin/screen -S t1484 /bin/bash --norc -i\r')
            await expect.poll(() => multiplexerInFront(s.pid)).toBe(true)
            expect(await terminalReader(s.pid)).toBe('program')
            const t = terminal('app', undefined, s.write, s.pid, multiplexerInFront)
            await sleep(600)
            t.type('claude\r')
            await expect.poll(() => t.claude).toEqual(['claude'])
            expect(WITH_ID.exec(t.out().split('\x15')[1].replace(/\r$/, ''))?.[1]).toBe('claude')
        } finally {
            // The server is no child of the shell: it would outlive this test
            execFileSync('/usr/bin/screen', ['-S', 't1484', '-X', 'quit'], { env: { SCREENDIR: s.home }, stdio: 'ignore', timeout: 5_000 })
            await s.close()
        }
    })

    for (const shell of ['zsh', 'bash'] as const) {
        test(`${shell}: the line after a pager goes in as typed`, async () => {
            const s = await realShell(shell)
            try {
                const t = terminal('app', undefined, s.write, s.pid)
                const deliver = (TerminalManager.prototype as unknown as { deliverOutput(id: string, data: string): void }).deliverOutput
                s.output.heard = (data) => deliver.call(t.tm, ID, data)
                fs.writeFileSync(path.join(s.home, 'long.txt'), Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n'))
                await expect.poll(() => terminalReader(s.pid)).toBe('prompt')
                for (const [keys, options] of [[['q'], '-X'], [['j', ' ', 'q'], ''], [['\x1b[B', 'q'], '-X']] as const) {
                    const [runs, linked] = [s.agent().filter((said) => said.args).length, t.claude.length]
                    t.type(`less ${options} long.txt\r`)
                    await expect.poll(() => terminalReader(s.pid)).toBe('program')
                    await sleep(300)
                    for (const key of keys) t.tm.writeInput(ID, key)
                    await expect.poll(() => terminalReader(s.pid)).toBe('prompt')
                    await sleep(200)
                    t.type('cd . && claude\r')
                    await expect.poll(() => s.agent().filter((said) => said.args).length, keys.join()).toBe(runs + 1)
                    // Whether the pager read the keys is not known: the line goes in as typed, and its Claude is found later
                    expect(t.claude.length - linked, keys.join()).toBe(0)
                    expect(t.out().endsWith('cd . && claude\r'), keys.join()).toBe(true)
                    expect(s.agent().filter((said) => said.args).at(-1)?.args, keys.join()).toEqual([])
                    t.type('bye\r')
                    await expect.poll(() => terminalReader(s.pid)).toBe('prompt')
                    await sleep(300)
                }
            } finally {
                await s.close()
            }
        })
    }

    for (const shell of ['zsh', 'bash'] as const) {
        test(`${shell}: the first line of a terminal taken over goes in as typed`, async () => {
            await Promise.all([
                { ahead: 'echo ', typed: 'claude', runs: null, printed: 'claude' },
                { ahead: 'cd one && ', typed: 'claude', runs: 'one', printed: null },
                { ahead: 'echo ', typed: 'codex', runs: null, printed: 'codex' }
            ].map(async ({ ahead, typed, runs, printed }) => {
                const s = await realShell(shell)
                try {
                    fs.mkdirSync(path.join(s.home, 'one'))
                    await expect.poll(() => terminalReader(s.pid)).toBe('prompt')
                    s.write('/bin/sleep 1\r')
                    await sleep(300)
                    s.write(ahead)
                    const t = terminal('daemon', undefined, s.write, s.pid)
                    let heard = ''
                    s.output.heard = (data) => {
                        heard += data
                        t.tracker.noteOutput(ID, data)
                    }
                    await takeOver(t)
                    await expect.poll(() => terminalReader(s.pid)).toBe('prompt')
                    await sleep(300)
                    t.type(typed + '\r')
                    if (printed) await expect.poll(() => new RegExp(`\\n${printed}\\r`).test(heard), ahead + typed).toBe(true)
                    if (runs) await expect.poll(() => path.basename(s.agent()[0]?.cwd ?? ''), ahead + typed).toBe(runs)
                    else {
                        await sleep(1_000)
                        expect(s.agent(), ahead + typed).toEqual([])
                    }
                    expect([t.out(), t.claude, t.codex], ahead + typed).toEqual([typed + '\r', [], []])
                } finally {
                    await s.close()
                }
            }))
        })
    }

    for (const shell of ['zsh', 'bash'] as const) {
        test(`${shell}: the first line of a terminal taken over, completed or erased by the shell, tells of its Codex and of no other terminal's`, async () => {
            const other = await realShell(shell)
            const elsewhere = terminal('daemon', undefined, other.write, other.pid)
            try {
                await expect.poll(() => terminalReader(other.pid)).toBe('prompt')
                await takeOver(elsewhere)
                // zsh takes the `/` it completed off again at Enter
                await Promise.all([{ ...COMPLETED, args: ['-C', shell === 'zsh' ? 'projects' : 'projects/'] }, { ...ERASED, args: ['--yolo'] }].map(async ({ typed, args }) => {
                    const s = await realShell(shell)
                    try {
                        fs.mkdirSync(path.join(s.home, 'projects'))
                        const t = terminal('daemon', undefined, s.write, s.pid)
                        await expect.poll(() => terminalReader(s.pid)).toBe('prompt')
                        await takeOver(t)
                        for (const data of [...typed, '\r']) t.tm.writeInput(ID, data)
                        await expect.poll(() => s.agent()[0]?.args, args.join(' ')).toEqual(args)
                        // The shell erases `codex` from this line: it starts none, while one has just come up next to it
                        if (args[0] === '-C') for (const data of [...'true; codex', '\x17', '\r']) elsewhere.tm.writeInput(ID, data)
                        await expect.poll(() => t.codex, { message: args.join(' '), timeout: 15_000 }).toEqual(['codex'])
                        await sleep(1_500)
                    } finally {
                        await s.close()
                    }
                }))
                expect([elsewhere.codex, elsewhere.out()]).toEqual([[], 'true; codex\x17\r'])
            } finally {
                await other.close()
            }
        })
    }

    test('a found Claude is saved as what it was started with', async () => {
        const s = await realShell('zsh', "alias cldy='claude --dangerously-skip-permissions'")
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1484-'))
        fs.mkdirSync(path.join(dir, 'sessions'))
        try {
            const t = terminal('app', undefined, s.write, s.pid)
            await expect.poll(() => terminalReader(s.pid)).toBe('prompt')
            await sleep(200)
            const next = async (line: string): Promise<string[]> => {
                const count = s.agent().filter((said) => said.args).length
                t.type('/bin/sleep 0.8\r')
                await sleep(400)
                t.type(line + '\r')
                await expect.poll(() => s.agent().filter((said) => said.args).length).toBe(count + 1)
                const { pid } = s.agent().filter((said) => said.args)[count]
                fs.writeFileSync(path.join(dir, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: line, startedAt: Date.now(), kind: 'interactive', entrypoint: 'cli' }))
                const commands: string[] = []
                await new ClaudeSessionSync({
                    configDir: () => dir, ptyPids: () => new Map([[s.pid, ID]]),
                    onConversation: (id, _conversation, found) => commands.push(t.tracker.commandOfFoundClaude(id, found, 'cldy --model haiku'))
                }).tick()
                t.type('bye\r')
                await expect.poll(() => terminalReader(s.pid)).toBe('prompt')
                await sleep(300)
                return commands
            }
            expect(await next('cldy')).toEqual(['cldy'])
            expect(await next('claude')).toEqual(['claude'])
            expect(await next('cldy --model opus 로그인')).toEqual(['cldy --model opus'])
        } finally {
            await s.close()
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    for (const shell of (Object.keys(SHELLS) as ShellName[]).filter((name) => SHELLS[name].file)) {
        test(`${shell}: only its prompt, or a shell's inside it, reads a line`, async () => {
            const s = await realShell(shell)
            try {
                const reads = async (): Promise<boolean> => await terminalReader(s.pid) === 'prompt'
                await expect.poll(reads).toBe(true)
                s.write('/bin/sleep 1\r')
                await expect.poll(reads).toBe(false)
                await expect.poll(reads).toBe(true)
                s.write('slow\r')
                await expect.poll(() => terminalReader(s.pid)).toBe('shell')
                await expect.poll(reads).toBe(true)
                for (const [starts, lines] of [['claude', 1], [SHELLS[shell].group, 2], ['sh launcher.sh', 3]] as const) {
                    s.write(starts + '\r')
                    await expect.poll(() => s.agent().filter((said) => said.args).length).toBe(lines)
                    expect(await terminalReader(s.pid), starts).toBe('program')
                    s.write('bye\r')
                    if (starts.startsWith('sh')) {
                        await sleep(200)
                        expect(await reads(), 'a script that reads').toBe(false)
                        s.write('\r')
                    }
                    await expect.poll(reads).toBe(true)
                }
                s.write('bash --norc\r')
                await sleep(400)
                s.write('exec /bin/zsh -f\r')
                await expect.poll(reads).toBe(true)
            } finally {
                await s.close()
            }
        })

        test(`${shell}: an agent its rc file started is in front, not the shell`, async () => {
            const s = await realShell(shell, 'claude')
            try {
                await expect.poll(() => s.agent().length).toBe(1)
                expect(await terminalReader(s.pid)).toBe('program')
            } finally {
                await s.close()
            }
        })

        test(`${shell}: the command at the prompt gets an id, and the lines after it arrive as typed`, async () => {
            const s = await realShell(shell)
            try {
                const t = terminal('app', undefined, s.write, s.pid)
                await expect.poll(s.prompts).toBeGreaterThan(0)
                await sleep(200)
                t.type('cldy\r')
                await expect.poll(() => s.agent()[0]?.args).toEqual(['--yolo', '--session-id', expect.stringMatching(/^[0-9a-f-]{36}$/)])
                for (const line of TO_AN_AGENT) {
                    t.type(line + '\r')
                    await sleep(300)
                }
                await expect.poll(() => s.agent().slice(1).map((said) => said.line)).toEqual(TO_AN_AGENT)
                expect(t.claude).toEqual(['cldy'])
                expect(t.codex).toEqual([])
            } finally {
                await s.close()
            }
        })

        test(`${shell}: a line entered right behind the command arrives whole`, async () => {
            const s = await realShell(shell)
            try {
                const t = terminal('app', undefined, s.write, s.pid)
                await expect.poll(s.prompts).toBeGreaterThan(0)
                await sleep(200)
                t.type('cldy\rclaude is slow today, why?\r')
                await expect.poll(() => s.agent().map((said) => said.line ?? said.args?.[0])).toEqual(['--yolo', 'claude is slow today, why?'])
                expect(t.out().endsWith('\rclaude is slow today, why?\r')).toBe(true)
                expect(t.claude).toEqual(['cldy'])
            } finally {
                await s.close()
            }
        })
    }
})
