import { expect, test } from '@playwright/test'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import ts from 'typescript'
import { AgentConversations } from '../../src/main/agentConversations'
import { BotService, resumeBase, type BotOpenInput, type BotSessionInfo } from '../../src/main/BotService'
import { createBotHome, readBotSession } from '../../src/main/botHomes'
import { createChatCommandLister } from '../../src/main/chatCommands'
import { forkCommand } from '../../src/main/chatFork'
import { ClaudeSessionSync, linkedClaudeHome, readClaudeHomes, runningClaude, type FoundClaude, type ProcessRow, type StoredLink } from '../../src/main/ClaudeSessionSync'
import { CLISessionTracker } from '../../src/main/CLISessionTracker'
import { claudeProjectSlug, TranscriptReader } from '../../src/main/TranscriptReader'
import { agentResumeInput, claudeCommandsOf, decideAgentCommand, inClaudeHome, savedClaudeCommand } from '../../src/shared/agentCommand'
import { botResumeCommand } from '../../src/shared/bots'
import type { AgentConversationFront } from '../../src/shared/conversation'
import type { TerminalSession } from '../../src/shared/types'

/**
 * T1566 — a Claude that runs with a configuration folder of its own (`cswap run 2 …`, or CLAUDE_CONFIG_DIR) is found, read,
 * linked by hand and opened again in that folder. Its other file is the app.
 */

const SHELL = 4100
const uuid = (n: number): string => `15661566-0000-4000-8000-${String(n).padStart(12, '0')}`
const LAUNCH = 'cswap run 2 --require-session -- --model opus --effort high --dangerously-skip-permissions'
let root: string
let own: string
let account: string
const children: ChildProcess[] = []

test.beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1566-')))
    own = path.join(root, 'claude')
    account = path.join(root, 'accounts', '2-me_x.com')
    for (const home of [own, account]) for (const part of ['sessions', 'projects']) fs.mkdirSync(path.join(home, part), { recursive: true })
})
test.afterEach(() => {
    for (const child of children.splice(0)) child.kill('SIGKILL')
    fs.rmSync(root, { recursive: true, force: true })
})

const register = (home: string, pid: number, sessionId: string, startedAt = 1): void =>
    fs.writeFileSync(path.join(home, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, startedAt, kind: 'interactive', entrypoint: 'cli' }))

function transcript(home: string, id: string, cwd: string, text = 'hello', startedAt = Date.now()): string {
    const folder = path.join(home, 'projects', claudeProjectSlug(cwd))
    fs.mkdirSync(folder, { recursive: true })
    const file = path.join(folder, `${id}.jsonl`)
    fs.writeFileSync(file, JSON.stringify({ type: 'user', cwd, sessionId: id, timestamp: new Date(startedAt).toISOString(), uuid: uuid(900), message: { role: 'user', content: text } }) + '\n')
    return file
}

/** A script named `claude` that sleeps, with this environment. */
async function claudeProcess(env: Record<string, string>): Promise<number> {
    const file = path.join(root, 'claude-bin', 'claude')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '#!/usr/bin/env node\nconsole.log("up"); setInterval(() => {}, 1000)\n', { mode: 0o755 })
    const child = spawn(file, ['--model', 'opus'], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'ignore'] })
    children.push(child)
    await new Promise((resolve) => child.stdout!.once('data', resolve))
    return child.pid!
}

test.describe('T1566 the folder a process runs with', () => {
    test('is read from the process, blanks and other alphabets in it too, and nothing else of its environment comes out', async () => {
        const odd = path.join(root, 'my accounts', '둘')
        fs.mkdirSync(odd, { recursive: true })
        const [plain, two, three, gone] = await Promise.all([
            claudeProcess({ T1566_SECRET: 'not-for-anyone' }),
            claudeProcess({ CLAUDE_CONFIG_DIR: account, T1566_SECRET: 'not-for-anyone' }),
            claudeProcess({ A: 'x', CLAUDE_CONFIG_DIR: odd, Z: 'y' }),
            claudeProcess({ CLAUDE_CONFIG_DIR: path.join(root, 'no-such-folder') })
        ])
        const homes = await readClaudeHomes([plain, two, three, gone])
        expect([...homes!]).toEqual(expect.arrayContaining([[two, [account]], [three, [odd]]]))
        expect(homes!.size).toBe(2)
        expect(JSON.stringify([...homes!])).not.toContain('not-for-anyone')
    })

    test('the conversation in front is the one its own folder names', async () => {
        const pid = await claudeProcess({ CLAUDE_CONFIG_DIR: account })
        expect(await runningClaude(pid, own), 'before its startup question is answered').toEqual({ sessionId: null, home: account })
        register(account, pid, uuid(1))
        register(own, pid, uuid(2))
        expect(await runningClaude(pid, own)).toEqual({ sessionId: uuid(1), home: account })
        const usual = await claudeProcess({ CLAUDE_CONFIG_DIR: own })
        register(own, usual, uuid(3))
        expect(await runningClaude(usual, own)).toEqual({ sessionId: uuid(3), home: undefined })
    })
})

test.describe('T1566 the terminal’s conversation', () => {
    interface Setup { rows?: Array<[number, ProcessRow]>; homes?: Record<number, string[]> | null; saved?: StoredLink }
    function setup({ rows = [], homes = {}, saved = {} }: Setup = {}) {
        const table = new Map<number, ProcessRow>([[SHELL, { ppid: 1, argv: '-zsh' }], ...rows])
        const s = { told: [] as Array<{ id: string } & FoundClaude>, listed: 0, asked: [] as number[], enteredAt: undefined as number | undefined, saved, table, homes }
        const sync = new ClaudeSessionSync({
            configDir: () => own,
            ptyPids: () => new Map([[SHELL, 't1']]),
            processes: async () => { s.listed++; return new Map(table) },
            homesOf: async (pids) => { s.asked.push(...pids); return s.homes && new Map(pids.flatMap((pid) => s.homes![pid] ? [[pid, s.homes![pid]] as const] : [])) },
            lineEnteredAt: () => s.enteredAt,
            storedLinks: () => new Map([['t1', s.saved]]),
            intervalMs: 1,
            onConversation: (_terminal, id, found) => { s.told.push({ id, ...found }); s.saved = { cliToolName: 'claude', cliSessionId: id, claudeConfigDir: found.home } }
        })
        return { ...s, state: s, sync }
    }
    const ME: [number, ProcessRow] = [process.pid, { ppid: SHELL, argv: '/x/claude --model opus' }]

    test('of an account’s Claude is found, with its folder', async () => {
        const t = setup({ rows: [ME], homes: { [process.pid]: [account] } })
        register(account, process.pid, uuid(1))
        await t.sync.tick()
        expect(t.state.told).toMatchObject([{ id: uuid(1), home: account }])
        await t.sync.tick()
        expect(t.state.told, 'told once').toHaveLength(1)
        expect(t.sync.conversationOf('t1')).toBe(uuid(1))
        expect(t.sync.knownHomes()).toEqual([own, account])
    })

    test('is told of again when another process holds it, for its options; not in the usual folder', async () => {
        for (const [home, told] of [[account, 2], [own, 1]] as const) {
            const t = setup({ rows: [ME], homes: { [process.pid]: [home] } })
            register(home, process.pid, uuid(1), 1)
            await t.sync.tick()
            await t.sync.tick()
            register(home, process.pid, uuid(1), 22)
            await t.sync.tick()
            await t.sync.tick()
            expect(t.state.told.map(({ id, sameProcess }) => [id, sameProcess])).toEqual(Array(told).fill([uuid(1), false]))
            fs.rmSync(path.join(home, 'sessions', `${process.pid}.json`))
        }
    })

    test('is told of again at the next pass, its words read again, when they could not be read', async () => {
        const t = setup({ rows: [ME] })
        const answers: string[] = []
        const sync = new ClaudeSessionSync({
            configDir: () => own, ptyPids: () => new Map([[SHELL, 't1']]), processes: async () => new Map(t.table), homesOf: async () => new Map([[process.pid, [account]]]), intervalMs: 1,
            onConversation: (_terminal, _id, { argv }) => { answers.push(argv); return argv === '' ? false : undefined }
        })
        await sync.tick()
        register(account, process.pid, uuid(1))
        t.table.set(process.pid, { ppid: SHELL, argv: '' })
        await sync.tick()
        await sync.tick()
        t.table.delete(process.pid)
        await sync.tick()
        t.table.set(...ME)
        for (let i = 0; i < 3; i++) await sync.tick()
        expect(answers).toEqual(['', '', ME[1].argv])
    })

    test('comes later than its process: the folder is asked for once and then only read', async () => {
        const t = setup({ rows: [ME], homes: { [process.pid]: [account] } })
        await t.sync.tick()
        expect(t.state.told).toEqual([])
        for (let i = 0; i < 20; i++) await t.sync.tick()
        register(account, process.pid, uuid(1))
        await t.sync.tick()
        expect(t.state.told).toMatchObject([{ id: uuid(1), home: account }])
        expect(t.state.asked).toEqual([process.pid])
    })

    test('no process list is asked for while nothing is entered, and one again after a line', async () => {
        const t = setup()
        for (let i = 0; i < 20; i++) await t.sync.tick()
        expect(t.state.listed, 'the first look at a terminal').toBe(1)
        t.state.enteredAt = performance.now()
        t.table.set(...ME)
        t.state.homes = { [process.pid]: [account] }
        register(account, process.pid, uuid(1))
        await t.sync.tick()
        expect(t.state.told).toMatchObject([{ id: uuid(1), home: account }])
        const listed = t.state.listed
        t.state.enteredAt = performance.now()
        for (let i = 0; i < 20; i++) await t.sync.tick()
        expect(t.state.listed, 'its Claude is known: lines typed to it ask nothing').toBe(listed)
        t.state.enteredAt = performance.now() - 61_000
        await t.sync.tick()
        expect(t.state.listed).toBe(listed)
    })

    test('lines typed to another agent ask for no process list while it runs', async () => {
        const codex = await claudeProcess({})
        const t = setup({ rows: [[codex, { ppid: SHELL, argv: 'codex --model x' }]] })
        await t.sync.tick()
        for (let i = 0; i < 20; i++) {
            t.state.enteredAt = performance.now()
            await t.sync.tick()
        }
        expect(t.state.listed).toBe(1)
        children.splice(0).forEach((child) => child.kill('SIGKILL'))
        t.table.delete(codex)
        t.table.set(...ME)
        t.state.homes = { [process.pid]: [account] }
        register(account, process.pid, uuid(1))
        await expect.poll(async () => { t.state.enteredAt = performance.now(); await t.sync.tick(); return t.state.told.length }).toBe(1)
    })

    test('a process list or an environment that cannot be read is asked for again', async () => {
        const t = setup({ rows: [ME], homes: null })
        register(account, process.pid, uuid(1))
        await t.sync.tick()
        expect(t.state.told).toEqual([])
        t.state.homes = { [process.pid]: [account] }
        await t.sync.tick()
        expect(t.state.told).toMatchObject([{ id: uuid(1), home: account }])
    })

    test('the same process in two folders by a link is one, in the folder the file is really in — with the link and without', async () => {
        const t = setup({ rows: [ME], homes: { [process.pid]: [account] } })
        register(account, process.pid, uuid(1))
        const link = path.join(own, 'sessions', `${process.pid}.json`)
        fs.symlinkSync(path.join(account, 'sessions', `${process.pid}.json`), link)
        await t.sync.tick()
        expect(t.state.told).toMatchObject([{ id: uuid(1), home: account }])
        fs.rmSync(link)
        await t.sync.tick()
        expect(t.sync.conversationOf('t1')).toBe(uuid(1))
        expect(t.state.told).toHaveLength(1)
    })

    test('a session linked before its folder was kept is told of again, once', async () => {
        const t = setup({ rows: [ME], homes: { [process.pid]: [account] }, saved: { cliToolName: 'claude', cliSessionId: uuid(1) } })
        register(account, process.pid, uuid(1))
        await t.sync.tick()
        await t.sync.tick()
        expect(t.state.told).toMatchObject([{ id: uuid(1), home: account }])
        expect(t.state.told).toHaveLength(1)
    })

    test('a file an earlier process of that pid left in the other folder does not win', async () => {
        const t = setup({ rows: [ME], homes: { [process.pid]: [account] } })
        register(own, process.pid, uuid(8), 1)
        register(account, process.pid, uuid(1), 2)
        fs.symlinkSync(path.join(account, 'sessions', `${process.pid}.json`), path.join(own, 'sessions', '1.json'))
        await t.sync.tick()
        expect(t.state.told).toMatchObject([{ id: uuid(1), home: account }])
    })

    test('a link that names no Claude folder is a plain file', () => {
        const elsewhere = path.join(root, 'elsewhere', 'x')
        fs.mkdirSync(elsewhere, { recursive: true })
        fs.writeFileSync(path.join(elsewhere, '1.json'), '{}')
        fs.symlinkSync(path.join(elsewhere, '1.json'), path.join(own, 'sessions', '1.json'))
        expect(linkedClaudeHome(path.join(own, 'sessions', '1.json'), 2)).toBeUndefined()
        expect(linkedClaudeHome(path.join(own, 'sessions'), 2)).toBeUndefined()
    })
})

test.describe('T1566 opened again', () => {
    const alias = (name: string): string | undefined => ({ c2: 'cswap run 2 --require-session --', cldy: 'claude --dangerously-skip-permissions' })[name]
    const again = (command: string, home?: string): string => inClaudeHome(agentResumeInput(decideAgentCommand(command, 'claude', alias).inputCommand, 'claude', uuid(1)), home, alias)

    for (const [command, typed] of [
        [LAUNCH, `${LAUNCH} --resume ${uuid(1)}`],
        ['cswap run 2', `cswap run 2 -- --resume ${uuid(1)}`],
        ['cswap run 2 --no-share --', `cswap run 2 --no-share -- --resume ${uuid(1)}`],
        ['c2 --model opus', `c2 --model opus --resume ${uuid(1)}`],
        ['cd ~/w && cswap run me@x.com -- --model opus "first words"', `cd ~/w && cswap run me@x.com -- --model opus --resume ${uuid(1)}`],
        [`cswap run 2 -- --resume ${uuid(7)} --model opus`, `cswap run 2 -- --model opus --resume ${uuid(1)}`],
        ['cswap run 2 -- --not-known --dangerously-skip-permissions', `cswap run 2 -- --resume ${uuid(1)}`]
    ]) test(`«${command}» keeps its account and gains nothing`, () => expect(again(command, '/h/2-me_x.com')).toBe(typed))

    for (const [command, typed] of [
        ['claude --model opus', `CLAUDE_CONFIG_DIR='/h/two' claude --model opus --resume ${uuid(1)}`],
        ['cldy', `CLAUDE_CONFIG_DIR='/h/two' cldy --resume ${uuid(1)}`],
        ['source ~/.env && claude', `source ~/.env && CLAUDE_CONFIG_DIR='/h/two' claude --resume ${uuid(1)}`],
        ['CLAUDE_CONFIG_DIR=/h/two claude', `CLAUDE_CONFIG_DIR=/h/two claude --resume ${uuid(1)}`],
        ['export CLAUDE_CONFIG_DIR=/h/two; claude', `export CLAUDE_CONFIG_DIR=/h/two; claude --resume ${uuid(1)}`]
    ]) test(`«${command}» runs in the conversation’s folder`, () => expect(again(command, '/h/two')).toBe(typed))

    test('a folder with a quote in its name stays one word, and the usual folder adds nothing', () => {
        expect(inClaudeHome('claude', "/h/it's")).toBe(`CLAUDE_CONFIG_DIR='/h/it'\\''s' claude`)
        expect(again('claude')).toBe(`claude --resume ${uuid(1)}`)
    })

    test('a bare claude gets the account of the launcher the session began with, not its options; another account never', () => {
        const home = '/h/2-me_x.com'
        expect(savedClaudeCommand({ cliCommand: 'claude', initialCommand: LAUNCH }, home)).toBe('cswap run 2 --require-session --')
        expect(savedClaudeCommand({ initialCommand: LAUNCH }, home)).toBe(LAUNCH)
        const aliases: Record<string, string> = { wide: 'cswap run 2 -- --dangerously-skip-permissions', wider: 'wide', two: 'cswap run 2' }
        const alias = (name: string): string | undefined => aliases[name]
        for (const name of ['wide', 'wider']) expect(savedClaudeCommand({ cliCommand: 'claude', initialCommand: name }, home, alias), 'its options cannot be left out').toBe('claude')
        expect(savedClaudeCommand({ cliCommand: 'claude', initialCommand: 'two -- --dangerously-skip-permissions' }, home, alias)).toBe('two --')
        expect(savedClaudeCommand({ cliCommand: 'claude', initialCommand: 'cswap run 3' }, home)).toBe('claude')
        expect(savedClaudeCommand({ cliCommand: 'cswap run 3' }, home)).toBeUndefined()
        expect(savedClaudeCommand({ cliCommand: 'cswap run you@x.com' }, home)).toBeUndefined()
        expect(savedClaudeCommand({ cliCommand: 'cswap run me@x.com' }, home)).toBe('cswap run me@x.com')
        expect(savedClaudeCommand({ cliCommand: 'claude --model x', initialCommand: LAUNCH }, undefined)).toBe('claude --model x')
    })

    test('the command of a found Claude is the launcher whose words it was given', () => {
        const tracker = new CLISessionTracker()
        const found = (argv: string): FoundClaude => ({ startedAt: Date.now() + 5, argv, sameProcess: false })
        expect(tracker.commandOfFoundClaude('t', found('/x/claude --model opus --effort high --dangerously-skip-permissions'), LAUNCH)).toBe(LAUNCH)
        expect(tracker.commandOfFoundClaude('t', found('/x/claude --model sonnet'), LAUNCH)).toBe('claude')
        const bare = 'cswap run 2 --require-session --'
        expect(tracker.commandOfFoundClaude('t', found('/x/claude --model opus --effort high --dangerously-skip-permissions'), bare, LAUNCH), 'its options are back once it is seen to have them').toBe(LAUNCH)
        expect(tracker.commandOfFoundClaude('t', found('/x/claude --permission-mode plan'), bare, LAUNCH)).toBe('claude')
        expect(tracker.commandOfFoundClaude('t', { ...found('/x/claude --permission-mode plan'), sameProcess: true }, bare, LAUNCH), 'after /clear').toBe(bare)
        for (const char of 'cswap run 2 -- --model opus\r') tracker.processInput('t', char, () => { throw new Error('no line of an account launcher is typed again') })
        expect(tracker.commandOfFoundClaude('t', found('/x/claude --model opus'))).toBe('cswap run 2 -- --model opus')
    })

    test('a thread and a bot stay on the account', () => {
        expect(forkCommand('claude', LAUNCH, uuid(1))).toBe(`${LAUNCH} --resume ${uuid(1)} --fork-session`)
        expect(forkCommand('claude', 'claude', uuid(1), undefined, null, '/h/two')).toBe(`CLAUDE_CONFIG_DIR='/h/two' claude --resume ${uuid(1)} --fork-session`)
        expect(botResumeCommand('claude', uuid(1), 'cswap run 2 --require-session -- --model opus')).toBe(`cswap run 2 --require-session -- --model opus --resume ${uuid(1)}`)
        expect(botResumeCommand('claude', uuid(1), 'cswap run 2')).toBe(`cswap run 2 -- --resume ${uuid(1)}`)
    })
})

test('T1566 a conversation and the commands are read from the folder of the session', () => {
    const cwd = path.join(root, 'work')
    transcript(account, uuid(1), cwd, 'kept by account two')
    const reader = new TranscriptReader({ claudeConfigDir: (key) => key === 's2' ? account : own, codexHome: () => root })
    expect(reader.read('s1', 'claude', uuid(1), cwd)).toBeNull()
    expect(JSON.stringify(reader.read('s2', 'claude', uuid(1), cwd)?.turns)).toContain('kept by account two')
    fs.mkdirSync(path.join(account, 'skills', 'only-two'), { recursive: true })
    fs.writeFileSync(path.join(account, 'skills', 'only-two', 'SKILL.md'), '---\nname: only-two\ndescription: x\n---\n')
    const list = createChatCommandLister({ home: root, claudeConfigDir: () => own, codexHome: () => root })
    expect(list('claude', cwd).some(({ name }) => name === 'only-two')).toBe(false)
    expect(list('claude', cwd, account).some(({ name }) => name === 'only-two')).toBe(true)
})

test.describe('T1566 linked by hand', () => {
    let session: TerminalSession
    let other: TerminalSession
    let front: AgentConversationFront
    let typed: string[]
    let service: AgentConversations
    const WIDE = '/x/claude --model opus --effort high --dangerously-skip-permissions'
    const PLAN = `${os.homedir()}/.local/bin/claude --permission-mode plan`
    test.beforeEach(() => {
        const cwd = path.join(root, 'work')
        fs.mkdirSync(cwd)
        session = { id: 's', name: 'S', cwd, type: 'regular', initialCommand: LAUNCH }
        other = { id: 'o', name: 'Other', cwd, type: 'regular' }
        front = { kind: 'claude', runningId: uuid(1), startedAt: Date.now(), argv: WIDE, claudeConfigDir: account }
        const tracker = new CLISessionTracker()
        typed = []
        service = new AgentConversations({
            sessions: () => [session, other], foreground: async () => front,
            update: (_id, values) => { delete session.claudeConfigDir; Object.assign(session, values) },
            write: (_id, data) => void typed.push(data), beforeResume: async () => undefined,
            codexHome: () => path.join(root, 'codex'), claudeConfigDir: () => own,
            commandOfRunning: (id, { startedAt, argv }, commands) => tracker.commandOfFoundClaude(id, { startedAt: startedAt ?? 0, argv: argv ?? '', sameProcess: false }, ...commands)
        })
        transcript(account, uuid(1), cwd, 'running in two', Date.now() - 5000)
        transcript(account, uuid(2), cwd, 'older in two')
        transcript(own, uuid(3), cwd, 'in the usual folder')
    })
    const linked = (): object => ({ id: session.cliSessionId, home: session.claudeConfigDir, command: session.cliCommand })

    test('the one Claude is on, while it runs: by its id, or by naming none', async () => {
        for (const input of [{ agent: 'claude' as const, id: uuid(1) }, {}, { agent: 'claude' as const }]) {
            session.cliSessionId = undefined
            expect(await service.connect('s', input)).toMatchObject({ status: 'connected', typed: false })
            expect(linked()).toEqual({ id: uuid(1), home: account, command: LAUNCH })
        }
        expect(typed).toEqual([])
    })

    for (const [name, home, initialCommand, cliCommand, unknown] of [
        ['on an account', () => account, LAUNCH, undefined, 'cswap run 2 --require-session --'],
        ['on an account, linked before', () => account, LAUNCH, LAUNCH, 'cswap run 2 --require-session --'],
        ['on an account, typed in a terminal', () => account, undefined, undefined, 'claude'],
        ['in the usual folder', () => own, 'claude --dangerously-skip-permissions', undefined, 'claude'],
        ['in the usual folder, linked before', () => own, 'claude', 'claude --dangerously-skip-permissions', 'claude']
    ] as const) for (const [how, id, force] of [['naming none', false, false], ['its id', true, false], ['force', true, true]] as const) {
        test(`a Claude in plan mode is not saved with the questions off: ${name}, by ${how}`, async () => {
            const folder = home() === account ? { claudeConfigDir: account } : {}
            transcript(home(), uuid(1), session.cwd, 'careful')
            const before = { initialCommand, cliCommand, cliToolName: cliCommand && 'claude', cliSessionId: cliCommand && uuid(1), ...folder }
            // `ps` prints no quotes: its words are no line for a shell
            for (const argv of [PLAN, undefined, '/x/claude --allowedTools Bash(git *) --model opus', '/x/claude --append-system-prompt avoid --dangerously-skip-permissions']) {
                Object.assign(session, before)
                front = { kind: 'claude', runningId: force ? null : uuid(1), startedAt: Date.now(), argv, ...folder }
                await service.connect('s', id ? { agent: 'claude', id: uuid(1), force } : {})
                expect(savedClaudeCommand(session, session.claudeConfigDir), String(argv)).toBe(unknown)
            }
        })
    }

    test('another than the running one is refused, forced or not', async () => {
        for (const force of [false, true]) await expect(service.connect('s', { agent: 'claude', id: uuid(2), force })).rejects.toMatchObject({ code: 'agent_running', details: { runningId: uuid(1) } })
        await expect(service.connect('s', { agent: 'claude', id: uuid(1), resume: true })).rejects.toMatchObject({ code: 'not_shell' })
        await expect(service.connect('s', { resume: true })).rejects.toMatchObject({ code: 'invalid_request' })
        await expect(service.connect('s', { agent: 'codex' })).rejects.toMatchObject({ code: 'no_running_agent' })
        expect(linked()).toEqual({ id: undefined, home: undefined, command: undefined })
    })

    test('while the app does not know which one runs, an id is taken with force, from that Claude’s folder only', async () => {
        front = { ...front, runningId: null }
        await expect(service.connect('s', {})).rejects.toMatchObject({ code: 'running_unknown' })
        await expect(service.connect('s', { agent: 'claude', id: uuid(1) })).rejects.toMatchObject({ code: 'not_started_here' })
        await expect(service.connect('s', { agent: 'claude', id: uuid(3), force: true })).rejects.toMatchObject({ code: 'not_found' })
        await service.connect('s', { agent: 'claude', id: uuid(1), force: true })
        expect(linked()).toEqual({ id: uuid(1), home: account, command: LAUNCH })
    })

    test('a Claude of the usual folder is not taken for one of the account the session used before', async () => {
        transcript(own, uuid(1), session.cwd, 'the same history in both')
        session.claudeConfigDir = account
        front = { ...front, argv: '/x/claude', claudeConfigDir: undefined }
        await service.connect('s', {})
        expect(session.claudeConfigDir).toBeUndefined()
        expect(session.cliCommand).toBe('claude')
    })

    test('one another session holds is still refused, and nothing runs in an empty terminal', async () => {
        Object.assign(other, { cliToolName: 'claude', cliSessionId: uuid(1) })
        await expect(service.connect('s', {})).rejects.toMatchObject({ code: 'linked_elsewhere' })
        front = { kind: 'shell', runningId: null, startedAt: null }
        await expect(service.connect('s', {})).rejects.toMatchObject({ code: 'no_running_agent' })
    })

    test('the list has the conversations of both folders, the running one first and marked', async () => {
        const old = new Date(Date.now() - 60_000)
        fs.utimesSync(path.join(account, 'projects', claudeProjectSlug(session.cwd), `${uuid(1)}.jsonl`), old, old)
        const { items } = await service.list('s')
        expect(items.map(({ id, running }) => `${id} ${running}`)[0], 'changed last or not').toBe(`${uuid(1)} true`)
        expect(items.slice(1).map(({ id, running }) => `${id} ${running}`).sort()).toEqual([`${uuid(2)} false`, `${uuid(3)} false`])
        expect(JSON.stringify(items), 'no path of a folder goes out').not.toContain(root)
    })

    test('one that is a link in the usual folder is listed once and linked where it really is', async () => {
        const folder = claudeProjectSlug(session.cwd)
        fs.symlinkSync(path.join(account, 'projects', folder, `${uuid(1)}.jsonl`), path.join(own, 'projects', folder, `${uuid(1)}.jsonl`))
        expect((await service.list('s')).items.filter(({ id }) => id === uuid(1))).toHaveLength(1)
        await service.connect('s', {})
        expect(session.claudeConfigDir).toBe(account)
    })

    test('resumed in a shell: on the account’s launcher, or in its folder; one of the usual folder leaves the account', async () => {
        front = { kind: 'shell', runningId: null, startedAt: null }
        session.claudeConfigDir = account
        await service.connect('s', { agent: 'claude', id: uuid(2), resume: true })
        delete session.initialCommand
        Object.assign(session, { cliCommand: undefined, claudeConfigDir: account })
        await service.connect('s', { agent: 'claude', id: uuid(2), resume: true })
        Object.assign(session, { cliCommand: LAUNCH, claudeConfigDir: account, cliToolName: 'claude' })
        await service.connect('s', { agent: 'claude', id: uuid(3), resume: true })
        expect(typed).toEqual([`${LAUNCH} --resume ${uuid(2)}`, `CLAUDE_CONFIG_DIR='${account}' claude --resume ${uuid(2)}`, `claude --resume ${uuid(3)}`])
        expect(session.claudeConfigDir).toBeUndefined()
    })
})

test.describe('T1566 a bot whose terminal a person ran another Claude in', () => {
    const OWN_COMMAND = 'claude --model haiku --dangerously-skip-permissions'
    let sessions: BotSessionInfo[]
    let opened: BotOpenInput[]
    let bots: BotService
    let home: string
    test.beforeEach(() => {
        sessions = []
        opened = []
        const botsRoot = path.join(root, 'bots')
        const deps: Partial<ConstructorParameters<typeof BotService>[0]> = {
            root: () => botsRoot, sessions: () => sessions, itemCounts: () => ({ open: 0, needsYou: 0 }), exited: () => false, close: () => undefined, assign: () => undefined,
            resumeCommand: async (agent, id, command, folder?: string) => inClaudeHome(botResumeCommand(agent, id, command ?? agent), folder),
            open: async (input) => { opened.push(input); return { sessionId: 'next', terminalStarted: true, promptSent: false } }
        }
        bots = new BotService(deps as ConstructorParameters<typeof BotService>[0])
        createBotHome(botsRoot, { name: 'keeper', soul: 'x', command: OWN_COMMAND })
        home = path.join(botsRoot, 'keeper')
    })
    const reopened = async (cliCommand: string | undefined): Promise<string> => {
        const session: BotSessionInfo & { claudeConfigDir: string } = { id: 's', bot: 'keeper', cliToolName: 'claude', cliSessionId: uuid(1), cliCommand, claudeConfigDir: account, workspacePath: home }
        sessions.push(session)
        bots.noteSession(session)
        sessions.length = 0
        await bots.open('keeper', { client: 'test' })
        return opened.at(-1)!.command
    }

    for (const [how, command, typed] of [
        ['a line of the launcher', 'cswap run 2', () => `cswap run 2 -- --resume ${uuid(1)}`],
        ['one with options', 'cswap run 2 --require-session -- --model opus', () => `cswap run 2 --require-session -- --resume ${uuid(1)}`],
        ['a line the app could not read', 'claude', () => `CLAUDE_CONFIG_DIR='${account}' claude --resume ${uuid(1)}`],
        ['the setting in front', "CLAUDE_CONFIG_DIR='/x' claude", () => `CLAUDE_CONFIG_DIR='${account}' claude --resume ${uuid(1)}`]
    ] as const) test(`${how}: opened again on that account and conversation, without the bot’s own options`, async () => {
        expect(await reopened(command)).toBe(typed())
        expect(opened.at(-1)!.conversation).toMatchObject({ id: uuid(1), claudeConfigDir: account })
    })

    test('its own command in that folder keeps its options', async () => {
        expect(await reopened(OWN_COMMAND)).toBe(`CLAUDE_CONFIG_DIR='${account}' ${OWN_COMMAND} --resume ${uuid(1)}`)
    })

    test('what it ran with is kept up with: no longer its own words', async () => {
        const session: BotSessionInfo = { id: 's', bot: 'keeper', cliToolName: 'claude', cliSessionId: uuid(1), cliCommand: OWN_COMMAND, claudeConfigDir: account, workspacePath: home }
        sessions.push(session)
        bots.noteSession(session)
        expect(readBotSession(home)).not.toHaveProperty('otherWords')
        expect(await reopened('claude')).toBe(`CLAUDE_CONFIG_DIR='${account}' claude --resume ${uuid(1)}`)
    })

    test('a folder that is no plain path is not taken from the file', () => {
        const file = path.join(home, '.climanager', 'session.json')
        for (const [folder, kept] of [[account, account], ['accounts/2', undefined], ['/x\rtouch y', undefined], [7, undefined]] as const) {
            fs.mkdirSync(path.dirname(file), { recursive: true })
            fs.writeFileSync(file, JSON.stringify({ agent: 'claude', conversationId: uuid(1), command: 'claude', claudeConfigDir: folder, at: 1 }))
            expect(readBotSession(home)?.claudeConfigDir).toBe(kept)
        }
        expect(resumeBase('claude --model x', 'claude')).toBe('claude --model x')
    })
})

test.describe('T1566 the check at app start', () => {
    /** index.ts’s own function on these sessions. */
    const checked = (...sessions: object[]): Array<Partial<TerminalSession>> => {
        const source = fs.readFileSync(path.join(__dirname, '../../src/main/index.ts'), 'utf8')
        const cut = (from: string, to: string): string => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)))
        const body = `${cut('const claudeHomeOf =', '/** The command a session')}${cut('function claudeConversationExists', '// The Mac\'s document frame')}\nvalidateCliSessionIds()`
        const js = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
        let stored = [{ id: 'w', sessions: sessions.map((session, at) => ({ id: `s${at}`, cliToolName: 'claude', cliCommand: 'claude', ...session })) }]
        const isFolder = (dir: string): boolean => fs.existsSync(dir) && fs.statSync(dir).isDirectory()
        const given = { path, readdirSync: fs.readdirSync, existsSync: fs.existsSync, isFolder, claudeConfigDir: () => own, linkedClaudeHome, console: { log: () => undefined, warn: () => undefined },
            store: { get: () => stored, set: (_key: string, value: typeof stored) => { stored = value } }, agyConversationExists: () => true, codexSessionLocator: { exists: () => true } }
        new Function(...Object.keys(given), js)(...Object.values(given))
        return stored[0].sessions as Array<Partial<TerminalSession>>
    }

    test('a session a version without folders went on with in the usual one keeps its conversation', () => {
        const cwd = path.join(root, 'work')
        transcript(own, uuid(1), cwd)
        transcript(account, uuid(2), cwd)
        for (const home of [own, account]) transcript(home, uuid(3), cwd)
        const kept = checked(...[1, 2, 3, 4].map((n) => ({ cliSessionId: uuid(n), claudeConfigDir: account, claudeProcess: '1:1' })))
        expect(kept[3], 'a link let go of leaves nothing').not.toHaveProperty('claudeProcess')
        expect(kept.map(({ cliSessionId, claudeConfigDir }) => [cliSessionId, claudeConfigDir])).toEqual([[uuid(1), undefined], [uuid(2), account], [uuid(3), account], [undefined, undefined]])
    })
})

test.describe('T1566 the line a session on an account is opened with again', () => {
    const WIDE_ARGV = '/x/claude --model opus --effort high --dangerously-skip-permissions'
    const ALIASES: Record<string, string> = { c2: 'cswap run 2 --', two: 'cswap run 2', cldy: 'claude --dangerously-skip-permissions' }
    type Kept = Partial<Pick<TerminalSession, 'claudeProcess' | 'cliToolName' | 'cliSessionId' | 'cliCommand' | 'initialCommand' | 'claudeConfigDir'>>
    const alias = (name: string): string | undefined => ALIASES[name]
    const typedFor = (s: Kept): string => inClaudeHome(agentResumeInput(decideAgentCommand(savedClaudeCommand(s, s.claudeConfigDir, alias), 'claude', alias).inputCommand, 'claude', s.cliSessionId!), s.claudeConfigDir, alias)

    /** What `ps` shows of the Claude a line starts: a real zsh reads it, stand-ins print the words they get. */
    function ran(line: string): string {
        const bin = path.join(root, 'bin')
        fs.mkdirSync(bin, { recursive: true })
        fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "/x/claude $*"\n', { mode: 0o755 })
        fs.writeFileSync(path.join(bin, 'cswap'), '#!/bin/sh\nwhile [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done\n[ $# -gt 0 ] && shift\necho "/x/claude $*"\n', { mode: 0o755 })
        const aliases = Object.entries(ALIASES).map(([name, value]) => `alias ${name}='${value}'\n`).join('')
        return execFileSync('/bin/zsh', ['-f', '-c', `setopt aliases\n${aliases}eval "$1"`, 'zsh', line], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin` } }).trim()
    }

    /** index.ts's own answer to the Claude the sync found. */
    function app(session: Kept, { areAliasesRead = true, aliases = ALIASES } = {}) {
        const source = fs.readFileSync(path.join(__dirname, '../../src/main/index.ts'), 'utf8')
        const from = source.indexOf('onConversation: (terminalId, cliSessionId, found) =>')
        const body = source.slice(from + 'onConversation: '.length, source.indexOf('\n        }\n', from) + '\n        }'.length)
        const js = ts.transpileModule(`return ${body}`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
        const tracker = new CLISessionTracker()
        if (areAliasesRead) tracker.setAliases(aliases)
        const saves: Kept[] = []
        const given = {
            store: { get: () => [{ sessions: [{ id: 't', ...session }] }], set: (_key: string, [{ sessions }]: Array<{ sessions: Kept[] }>) => void Object.assign(session, { claudeProcess: sessions[0].claudeProcess }) }, console: { log: () => undefined }, cliSessionTracker: tracker, areShellAliasesRead: areAliasesRead,
            decideAgentCommand, savedClaudeCommand, claudeCommandsOf,
            persistDetectedSession: ({ cliSessionId, baseCommand, claudeConfigDir, claudeProcess }: { cliSessionId: string; baseCommand: string; claudeConfigDir?: string; claudeProcess?: string }) => {
                const { recognized, storedCommand } = decideAgentCommand(baseCommand, 'claude', (name) => tracker.resolveAlias(name))
                Object.assign(session, { cliSessionId, cliToolName: 'claude', claudeConfigDir, claudeProcess, ...(recognized ? { cliCommand: storedCommand } : {}) })
                saves.push({ ...session })
            }
        }
        const found = new Function(...Object.keys(given), js)(...Object.values(given)) as (terminal: string, id: string, found: FoundClaude) => unknown
        return { tracker, saves, sees: (argv: string, process: string, sameProcess = false): unknown => found('t', uuid(1), { startedAt: Date.now() + 5, argv, sameProcess, home: account, process }) }
    }

    for (const line of [
        LAUNCH, 'cswap run 2', 'c2 --model opus', 'two -- --model opus --dangerously-skip-permissions', 'cldy', 'cldy --model opus', 'claude --model opus',
        `${LAUNCH} "look at it"`, 'cldy "say what --model does"', "cswap run 2 -- --allowedTools 'Bash(git *)' --model opus", 'cswap run 2 -- --model opus --frobnicate x'
    ]) test(`«${line}» keeps its options, however often the app starts`, () => {
        const session: Kept = { initialCommand: line }
        const first = ran(line)
        app(session).sees(first, 'first')
        const again = typedFor(session)
        expect(again).toBe(inClaudeHome(agentResumeInput(decideAgentCommand(line, 'claude', alias).inputCommand, 'claude', uuid(1)), account, alias))
        // the terminal daemon kept that Claude
        app(session).sees(first, 'first')
        expect(typedFor(session), 'still running').toBe(again)
        for (let start = 1; start <= 3; start++) {
            app(session).sees(ran(typedFor(session)), `start ${start}`)
            expect(typedFor(session), `start ${start}`).toBe(again)
        }
    })

    test('one started again with its own words is not saved again', () => {
        const session: Kept = { initialCommand: LAUNCH, cliToolName: 'claude', cliSessionId: uuid(1), cliCommand: LAUNCH, claudeConfigDir: account }
        const { sees, saves } = app(session)
        sees(ran(typedFor(session)), 'next')
        expect(saves).toEqual([])
        expect(session.claudeProcess, 'but whose words these are').toBe('next')
    })

    for (const [how, line, again] of [
        ['typed by hand', `cswap run 2 -- --permission-mode plan --resume ${uuid(1)}`, `cswap run 2 -- --permission-mode plan --resume ${uuid(1)}`],
        ['from a script', '', `cswap run 2 --require-session -- --resume ${uuid(1)}`]
    ]) test(`the same conversation gone on with in plan mode has the questions on again: ${how}`, () => {
        const session: Kept = { initialCommand: LAUNCH, cliToolName: 'claude', cliSessionId: uuid(1), cliCommand: LAUNCH, claudeConfigDir: account }
        const { sees, tracker } = app(session)
        for (const char of line && `${line}\r`) tracker.processInput('t', char, () => undefined)
        sees(`/x/claude --permission-mode plan --resume ${uuid(1)}`, 'next')
        expect(typedFor(session)).toBe(again)
        sees(`/x/claude --permission-mode plan --resume ${uuid(1)}`, 'next', true)
        expect(typedFor(session), 'after /clear').toBe(again)
    })

    for (const [how, argv, again] of [
        ['in plan mode', '/x/claude --permission-mode plan', 'cswap run 2 --require-session --'],
        ['with the first line’s options', WIDE_ARGV, LAUNCH]
    ]) for (const [left, link] of [
        ['emptied', {}],
        ['emptied but for the process', { claudeProcess: 'next' }],
        ['another tool’s', { cliToolName: 'codex', cliSessionId: uuid(3), cliCommand: 'codex --yolo', claudeProcess: 'next' }]
    ] as const) test(`a Claude ${how} is linked again as it runs when the link was ${left}`, () => {
        const session: Kept = { initialCommand: LAUNCH, ...link }
        app(session).sees(argv, 'next', true)
        expect(typedFor(session)).toBe(`${again} --resume ${uuid(1)}`)
    })

    test('after /clear while the app was closed, the process it knows keeps the options', () => {
        const session: Kept = { initialCommand: 'cldy "say what --model does"', cliToolName: 'claude', cliSessionId: uuid(2), cliCommand: 'cldy', claudeConfigDir: account, claudeProcess: 'first' }
        app(session).sees(ran(session.initialCommand!), 'first')
        expect(session).toMatchObject({ cliSessionId: uuid(1), cliCommand: 'cldy' })
    })

    test('words that cannot be read yet change nothing, and are asked for again', () => {
        const plan = '/x/claude --permission-mode plan'
        for (const cliCommand of [LAUNCH, 'c2 --model opus']) {
            const session: Kept = { initialCommand: cliCommand, cliToolName: 'claude', cliSessionId: uuid(1), cliCommand, claudeConfigDir: account }
            for (const argv of ['', '(claude)', '[claude]']) expect(app(session).sees(argv, 'next'), argv).toBe(false)
            expect(app(session, { areAliasesRead: false }).sees(plan, 'next'), 'the aliases are read a moment after the app started').toBe(false)
            expect(session.cliCommand).toBe(cliCommand)
        }
        const session: Kept = { cliToolName: 'claude', cliSessionId: uuid(1), cliCommand: 'c2 --model opus', claudeConfigDir: account }
        expect(app(session, { aliases: {} }).sees('/x/claude --model opus', 'next'), 'the aliases could not be read').toBeUndefined()
        expect(session.cliCommand).toBe('c2 --model opus')
    })
})
