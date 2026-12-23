import { expect, test } from '@playwright/test'
import { execFileSync } from 'child_process'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { AgentStarts, firstPromptAgent, FirstPromptFiles, FIRST_PROMPT_FEATURES, readClaudeRegistry, type AgentStartDeps } from '../../src/main/firstPrompt'
import type { Workspace } from '../../src/shared/types'

/**
 * T860 — a new session's first prompt goes in with the start command (decision 0033), without Electron: which commands
 * take it, that a real shell hands the words over untouched and runs none of them, what counts as «it went in», and
 * that a caller who sends the pending prompt again does not double it.
 */

/** Date.now runs this much faster; the module's own sleeps do not. */
const FASTER = 20
const realNow = Date.now
function runFaster(): void {
    const began = realNow()
    Date.now = () => began + (realNow() - began) * FASTER
}
let root = ''
test.beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "climanger t860 it's-")) })
test.afterEach(() => {
    Date.now = realNow
    fs.rmSync(root, { recursive: true, force: true })
})

const AWKWARD = `"double" 'single' $HOME \`touch PWNED1\` $(touch PWNED2) \\back !! ; touch PWNED3 & | > PWNED4\n둘째 줄 한글 🙂 \${PATH}\n\t-- --flag <<EOF`
const aliases = (name: string): string | undefined => ({ cldy: 'claude --dangerously-skip-permissions', cldp: 'claude -p', cldr: 'claude --resume' })[name]

test.describe('T860 which commands take the prompt', () => {
    for (const command of [
        'claude', 'cldy', 'glm-on && cldy --model opus', '/opt/homebrew/bin/claude', "'/Applications/My Tools/claude' --verbose",
        'claude --dangerously-skip-permissions --model opus --effort high', 'claude --allowedTools Read Write', 'claude --add-dir /tmp'
    ]) test(`given: ${command}`, () => expect(firstPromptAgent(command, 'hi', aliases)).toBe('claude'))

    // what `clim open` gives the app for Codex (orch-lab, 2026-12-23)
    for (const command of [
        'codex', 'codex --dangerously-bypass-approvals-and-sandbox -c check_for_update_on_startup=false -m gpt-6-sol -c model_reasoning_effort=xhigh',
        "codex --dangerously-bypass-approvals-and-sandbox -c check_for_update_on_startup=false --add-dir '/tmp/a folder'",
        'OPENAI_API_KEY="$(security find-generic-password -s x -w)" codex -p api -c model_reasoning_effort=xhigh'
    ]) test(`given: ${command}`, () => expect(firstPromptAgent(command, 'hi', aliases)).toBe('codex'))

    for (const command of ['codex exec', 'codex resume 11111111-1111-4111-8111-111111111111', 'codex resume --last', 'codex fork', 'codex "a prompt"', 'codex login', 'codex --new-flag'])
        test(`typed as before: ${command}`, () => expect(firstPromptAgent(command, 'hi', aliases)).toBeNull())

    for (const command of [
        undefined, 'zsh', 'agy', 'opencode', 'aswap run claude', 'claude -p', 'cldp', 'cldr', 'claude "already a prompt"', 'claude --some-new-flag',
        'claude | tee log', 'claude < notes.txt', 'claude --resume 11111111-1111-4111-8111-111111111111', 'claude $EXTRA', 'claude mcp list', 'claude &&'
    ]) test(`typed as before: ${command}`, () => expect(firstPromptAgent(command, 'hi', aliases)).toBeNull())

    test('a prompt that is a command of the agent stays typed', () => {
        for (const prompt of ['/compact', ' /eli5 this', '!ls']) expect(firstPromptAgent('claude', prompt), prompt).toBeNull()
        for (const prompt of ['doctor', '-p is a flag', '@notes.md read it', 'see /tmp/x']) expect(firstPromptAgent('claude', prompt), prompt).toBe('claude')
    })

    test('the features name every agent that takes it', () => expect(FIRST_PROMPT_FEATURES).toEqual(['first-prompt-in-command:claude', 'first-prompt-in-command:codex']))
})

function starts(over: Partial<AgentStartDeps> = {}, screen: Partial<AgentStartDeps['screen']> = {}) {
    const dir = path.join(root, 'first prompts')
    const live = { front: { kind: 'shell' } as { kind: string; pid?: number }, registry: null as ReturnType<AgentStartDeps['registry']>, shell: 'zsh' as string | null, terminal: true, alive: true }
    const service = new AgentStarts({
        files: new FirstPromptFiles(dir),
        shellName: async () => live.shell,
        front: async () => live.front,
        registry: () => live.registry,
        conversationId: () => 'conv',
        spokeSince: () => false,
        hasTerminal: () => live.terminal,
        isAlive: () => live.alive,
        screen: { flush: async () => {}, showsAwaitingInput: () => false, showsBusy: () => false, showsUnusedInputBox: () => false, lastOutputAt: () => 0, ...screen },
        ...over
    })
    const file = path.join(dir, 's.txt')
    return { service, live, dir, file, offer: (prompt = 'hi', wanted = () => true) => service.offer('s', 'claude', prompt, wanted) }
}

test.describe('T860 handing it over', () => {
    for (const shell of ['zsh', 'bash', 'sh']) {
        test(`${shell} passes the words untouched and runs none of them`, async () => {
            const { service, offer } = starts()
            offer(AWKWARD)
            const cwd = path.join(root, 'cwd')
            const bin = path.join(root, 'claude')
            fs.mkdirSync(cwd)
            fs.writeFileSync(bin, '#!/bin/sh\ncat > "$OUT"\nprintf "%s\\n" "$@" > "$OUT.args"\n', { mode: 0o755 })
            const out = path.join(root, 'out')
            const line = `'${bin.replace(/'/g, `'\\''`)}' --session-id X${await service.take('s')}`
            execFileSync(`/bin/${shell}`, ['-c', line], { cwd, env: { PATH: '/usr/bin:/bin', HOME: root, OUT: out } })
            expect(fs.readFileSync(out, 'utf8')).toBe(AWKWARD)
            expect(fs.readFileSync(`${out}.args`, 'utf8')).toBe('--session-id\nX\n')
            expect(fs.readdirSync(cwd)).toEqual([])
            expect(line).not.toContain('PWNED')
        })
    }

    for (const prompt of [AWKWARD, '-dash first', 'resume']) test(`Codex gets it as one argument after its own: ${JSON.stringify(prompt.slice(0, 12))}`, async () => {
        const { service } = starts()
        service.offer('s', 'codex', prompt, () => true)
        const bin = path.join(root, 'codex')
        const out = path.join(root, 'out')
        const cwd = path.join(root, 'cwd')
        fs.mkdirSync(cwd)
        fs.writeFileSync(bin, '#!/bin/sh\nprintf "%s\\0" "$KEY" "$@" > "$OUT"\n', { mode: 0o755 })
        // the environment in front runs as the person wrote it, once, by the shell
        const line = `KEY="$(echo from-the-shell)" codex -p api${await service.take('s')}`
        execFileSync('/bin/zsh', ['-c', line], { cwd, env: { PATH: `${root}:/usr/bin:/bin`, HOME: root, OUT: out } })
        expect(fs.readFileSync(out, 'utf8').split('\0')).toEqual(['from-the-shell', '-p', 'api', '--', prompt, ''])
        expect(fs.readdirSync(cwd)).toEqual([])
    })

    test('only this account can read the file, and it is given once', async () => {
        const { service, offer, dir, file } = starts()
        offer('secret words')
        expect(await service.take('s')).toContain(' < ')
        expect(fs.statSync(file).mode & 0o777).toBe(0o600)
        expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
        expect(await service.take('s')).toBe('')
        expect(await service.take('other')).toBe('')
    })

    test('another shell, a withdrawn caller and an unwritable folder leave it to typing', async () => {
        const fish = starts()
        fish.live.shell = 'fish'
        fish.offer()
        const gone = starts()
        gone.offer('hi', () => false)
        const blocked = starts({ files: new FirstPromptFiles(path.join(root, 'claude-file', 'x')) })
        fs.writeFileSync(path.join(root, 'claude-file'), '')
        blocked.offer()
        for (const one of [fish, gone, blocked]) {
            expect(await one.service.take('s')).toBe('')
            expect((await one.service.outcome('s')).kind).toBe('declined')
        }
    })

    test('a window that never asks: typed after all', async () => {
        runFaster()
        const { service, offer } = starts()
        offer()
        expect((await service.outcome('s')).kind).toBe('declined')
        expect(await service.take('s')).toBe('')
    })

    test('the file stays while no agent was seen, and goes with the agent, the session or the next app start', async () => {
        runFaster()
        const slow = starts()
        slow.offer()
        await slow.service.take('s')
        expect((await slow.service.outcome('s')).kind).toBe('late')
        expect(fs.existsSync(slow.file)).toBe(true)
        slow.live.front = { kind: 'claude', pid: 7 }
        const landed = slow.service.landed('s')
        await expect.poll(() => fs.existsSync(slow.file)).toBe(false)
        slow.live.registry = { promptedAt: Date.now() + 1000 }
        slow.live.terminal = true
        slow.service.noteEvent({ tool: 'claude', kind: 'turn-start', cliSessionId: 'conv', at: Date.now() })
        slow.service.forget('s')
        expect(await landed).toBe(false)

        slow.offer()
        await slow.service.take('s')
        expect(fs.existsSync(slow.file)).toBe(true)
        new FirstPromptFiles(slow.dir).clear()
        expect(fs.readdirSync(slow.dir)).toEqual([])
    })
})

test.describe('T860 did it go in', () => {
    const CLAUDE = { kind: 'claude', pid: 7 }

    test('the hook, the registry, the conversation file and a running turn each say so', async () => {
        const cases: [string, (s: ReturnType<typeof starts>) => void, Partial<AgentStartDeps>?, Partial<AgentStartDeps['screen']>?][] = [
            ['hook', (s) => s.service.noteEvent({ tool: 'claude', kind: 'turn-start', cliSessionId: 'conv', at: Date.now() })],
            ['registry', (s) => { s.live.registry = { status: 'idle', promptedAt: Date.now() } }],
            ['conversation', () => {}, { spokeSince: () => true }],
            ['screen', () => {}, {}, { showsBusy: () => true }]
        ]
        for (const [name, say, over, screen] of cases) {
            const s = starts(over, screen)
            s.offer()
            await s.service.take('s')
            s.live.front = CLAUDE
            say(s)
            expect((await s.service.outcome('s')).kind, name).toBe('taken')
            expect(fs.existsSync(s.file), name).toBe(false)
        }
    })

    test('a turn of before the hand-over is not it', async () => {
        runFaster()
        const s = starts()
        s.service.noteEvent({ tool: 'claude', kind: 'turn-start', cliSessionId: 'conv', at: Date.now() - 60_000 })
        s.live.registry = { status: 'busy', promptedAt: Date.now() - 60_000 }
        s.offer()
        await s.service.take('s')
        s.live.front = CLAUDE
        expect((await s.service.outcome('s')).kind).toBe('late')
    })

    test('a startup question: pending, then in after the answer', async () => {
        runFaster()
        let asks = true
        let printed = 1
        const s = starts({}, { showsAwaitingInput: () => asks, lastOutputAt: () => printed })
        s.offer()
        await s.service.take('s')
        s.live.front = CLAUDE
        expect((await s.service.outcome('s')).kind).toBe('question')
        const landed = s.service.landed('s')
        asks = false
        printed++
        s.live.registry = { status: 'busy', promptedAt: Date.now() }
        expect(await landed).toBe(true)
    })

    test('an agent that ends, and one that is ready and never took it, are told apart from a slow one', async () => {
        runFaster()
        const ended = starts()
        ended.offer()
        await ended.service.take('s')
        ended.live.front = CLAUDE
        setTimeout(() => { ended.live.front = { kind: 'shell' }; ended.live.alive = false }, 600)
        expect((await ended.service.outcome('s')).kind).toBe('ended')

        const deaf = starts({}, { showsUnusedInputBox: () => true })
        deaf.offer()
        await deaf.service.take('s')
        deaf.live.front = CLAUDE
        deaf.live.registry = { status: 'idle' }
        expect((await deaf.service.outcome('s')).kind).toBe('ignored')

        // no registry to ask: its empty input box after the whole minute says the same
        const silent = starts({}, { showsUnusedInputBox: () => true })
        silent.offer()
        await silent.service.take('s')
        silent.live.front = CLAUDE
        expect((await silent.service.outcome('s')).kind).toBe('ignored')
    })

    test('ready for typing: the hook, then the registry, and nothing for an agent that says nothing', async () => {
        const s = starts()
        const since = Date.now()
        expect(await s.service.ready('s', since)).toBe(false)
        s.live.front = CLAUDE
        expect(await s.service.ready('s', since)).toBe(false)
        s.live.registry = { status: 'busy' }
        expect(await s.service.ready('s', since)).toBe(false)
        s.live.registry = { status: 'idle' }
        expect(await s.service.ready('s', since)).toBe(true)
        s.live.registry = null
        s.service.noteEvent({ tool: 'claude', kind: 'session-start', cliSessionId: 'conv', at: since })
        expect(await s.service.ready('s', since)).toBe(true)
        s.live.front = { kind: 'codex', pid: 7 }
        expect(await s.service.ready('s', since)).toBe(false)
    })

    test('the registry file is read by process, and a missing or half-written one says nothing', () => {
        fs.mkdirSync(path.join(root, 'sessions'))
        fs.writeFileSync(path.join(root, 'sessions', '7.json'), '{"status":"idle"}')
        fs.writeFileSync(path.join(root, 'sessions', '8.json'), '{"status":')
        expect(readClaudeRegistry(root, 7)).toEqual({ status: 'idle' })
        expect(readClaudeRegistry(root, 8)).toBeNull()
        expect(readClaudeRegistry(root, 9)).toBeNull()
    })
})

test.describe('T860 the opener', () => {
    /** The service over a terminal whose agent asks to trust the folder until `answer()`. */
    type Live = { asks: boolean; promptedAt: number; printed: number; alive: boolean; unused: boolean; front: { kind: string; pid?: number }; handsOver: boolean }
    function app(asksFirst = true, onGiven: (live: Live, id: string, starts: AgentStarts) => void = (live) => { if (!live.asks) live.promptedAt = Date.now() }) {
        const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'w', path: root, sessions: [{ id: 'lead' }, { id: 'other' }] }] }
        const store = { get: (key: string) => structuredClone(data[key]), set: (key: string, value: unknown) => { data[key] = structuredClone(value) } }
        const writes: string[] = []
        const noted: { text: string; caller?: string; client?: string }[] = []
        const live: Live = { asks: asksFirst, promptedAt: 0, printed: 1, alive: true, unused: false, front: { kind: 'claude', pid: 7 }, handsOver: true }
        const mirror = {
            attach() {}, detach() {}, flush: async () => {}, screen: () => ['x'], inputBox: () => null, codexInput: () => null, opencodeInput: () => null,
            hasExited: () => false, lastOutputAt: () => live.printed, lastScreenChangeAt: () => 0, showsBusy: () => writes.length > 0, showsIdleInputBox: () => false,
            showsUnusedInputBox: () => live.unused, showsAwaitingInput: () => live.asks, asksQuestion: () => live.asks, isPartial: () => false, bracketedPaste: () => true,
            summary: () => ({ text: '' })
        }
        const agentStarts = new AgentStarts({
            files: new FirstPromptFiles(path.join(root, 'prompts')), shellName: async () => (live.handsOver ? 'zsh' : 'fish'), front: async () => live.front,
            registry: () => (live.promptedAt ? { status: 'idle', promptedAt: live.promptedAt } : null),
            conversationId: () => undefined, spokeSince: () => false, screen: mirror, hasTerminal: () => true, isAlive: () => live.alive
        })
        const service = new ControlApiService({
            store, mirror, starts: agentStarts, hookStatus: () => null, relations: { recordOpened() {}, forget() {} },
            terminals: { events: new EventEmitter(), hasTerminal: () => true, hasChildProcess: async () => true, foregroundProgram: async () => 'x', attachedPty: () => 1, writeInput: (_: string, text: string) => { writes.push(text); return true } },
            noteApiInput: (_: string, text: string, origin: { caller?: string; client?: string }) => noted.push({ text, ...origin }),
            broadcast: (_: string, event: { type?: string; sessionId?: string }) => { if (event.type === 'opened') void agentStarts.take(event.sessionId!).then(() => { onGiven(live, event.sessionId!, agentStarts) }) }
        } as unknown as ControlApiDeps)
        const open = (over: object = {}) => service.openSession({ workspaceId: 'w', command: 'claude', prompt: 'do the work', client: 'clim', caller: 'lead', ...over })
        const answer = async (): Promise<void> => {
            live.asks = false
            live.printed++
            live.promptedAt = Date.now()
            await new Promise((resolve) => setTimeout(resolve, 2_300))
        }
        return { live, service, writes, noted, open, answer, sessions: () => (data.workspaces as Workspace[])[0].sessions }
    }
    const typedText = (writes: string[]): string[] => writes.filter((text) => text !== '\r')

    /** Decision 0033: `clim` types the prompt itself when neither is said, so only a certain «no» may say neither. */
    const SHELL = { kind: 'shell', pid: 1 }
    const ENDS: [string, 'pending' | 'neither', (live: Live, id: string, starts: AgentStarts) => void][] = [
        ['a slow shell: no agent seen for a minute', 'pending', (live) => { live.front = SHELL }],
        ['another program first (`setup && claude`)', 'pending', (live) => { live.front = { kind: 'other', pid: 3 } }],
        ['the process list cannot be read', 'pending', (live) => { live.front = { kind: 'unknown' } }],
        ['a startup question', 'pending', (live) => { live.asks = true }],
        ['a login or welcome screen the app does not know, no hook and no registry', 'pending', () => {}],
        ['ready and idle without it', 'pending', (live) => { live.unused = true }],
        ['suspended with Ctrl-Z', 'pending', (live) => { setTimeout(() => { live.front = SHELL }, 700) }],
        ['the agent ended', 'neither', (live) => { setTimeout(() => { live.front = SHELL; live.alive = false }, 700) }],
        ['the terminal ended', 'neither', (_live, id, starts) => { setTimeout(() => starts.forget(id), 300) }]
    ]
    for (const [name, answers, happens] of ENDS) test(`not seen going in — ${name}: ${answers}`, async () => {
        runFaster()
        const a = app(false, happens)
        const opened = await a.open()
        expect(opened.promptSent).toBe(false)
        expect(opened.promptPending).toBe(answers === 'pending' ? true : undefined)
        expect(opened.note).toBeTruthy()
        expect(a.writes).toEqual([])
        await a.service.sendInput(opened.session.id, { text: 'do the work', client: 'clim', caller: 'lead' })
        expect(typedText(a.writes)).toEqual(answers === 'pending' ? [] : ['do the work'])
    })

    test('never handed over: typed, and answered as before', async () => {
        const a = app(false, (live) => { live.promptedAt = 0 })
        a.live.handsOver = false
        const opened = await a.open()
        expect(opened).toMatchObject({ promptSent: true })
        expect(opened.promptPending).toBeUndefined()
        expect(typedText(a.writes)).toEqual(['do the work'])
    })

    test('an ignored prompt is the opener\'s only once it goes in', async () => {
        runFaster()
        const a = app(false, (live) => { live.unused = true })
        await a.open()
        expect(a.noted).toEqual([])
        a.live.unused = false
        a.live.promptedAt = Date.now()
        a.live.printed++
        await expect.poll(() => a.noted).toEqual([{ text: 'do the work', caller: 'lead', client: 'clim' }])
    })

    test('goes in with the command: sent, nothing typed, the opener on record, no guard left', async () => {
        const a = app(false)
        const opened = await a.open()
        expect(opened).toMatchObject({ promptSent: true })
        expect(opened.promptPending).toBeUndefined()
        expect(a.writes).toEqual([])
        expect(a.noted).toEqual([{ text: 'do the work', caller: 'lead', client: 'clim' }])
        expect(JSON.stringify(a.sessions())).not.toContain('do the work')
        await a.service.sendInput(opened.session.id, { text: 'do the work', client: 'clim', caller: 'lead' })
        expect(typedText(a.writes)).toEqual(['do the work'])
    })

    test('behind a trust question: the same caller sending it again types nothing, once', async () => {
        runFaster()
        const a = app()
        const opened = await a.open()
        expect(opened).toMatchObject({ promptSent: false, promptPending: true })
        expect(opened.note).toContain('do not send the prompt again')
        expect(a.noted).toHaveLength(1)
        await a.answer()
        const again = await a.service.sendInput(opened.session.id, { text: 'do the work\n', client: 'clim', caller: 'lead' })
        expect(again).toMatchObject({ submitted: true, note: expect.stringContaining('Not typed') })
        expect(a.writes).toEqual([])
        expect(a.noted).toHaveLength(1)
        await a.service.sendInput(opened.session.id, { text: 'do the work', client: 'clim', caller: 'lead' })
        expect(typedText(a.writes)).toEqual(['do the work'])
    })

    test('other words, another caller, another client and two minutes later are typed', async () => {
        runFaster()
        const a = app()
        const { session } = await a.open()
        await a.answer()
        await a.service.sendInput(session.id, { text: 'something else', client: 'clim', caller: 'lead' })
        await a.service.sendInput(session.id, { text: 'do the work', client: 'clim', caller: 'other' })
        await a.service.sendInput(session.id, { text: 'do the work', client: 'clim' })
        await a.service.sendInput(session.id, { text: 'do the work', client: 'curl', caller: 'lead' })
        expect(typedText(a.writes)).toEqual(['something else', 'do the work', 'do the work', 'do the work'])
        await new Promise((resolve) => setTimeout(resolve, 6_200))
        await a.service.sendInput(session.id, { text: 'do the work', client: 'clim', caller: 'lead' })
        expect(typedText(a.writes)).toHaveLength(5)
    })

    test('an opener with no session of its own is known by its client', async () => {
        runFaster()
        const a = app()
        const { session } = await a.open({ caller: undefined })
        await a.service.sendInput(session.id, { text: 'do the work', client: 'other' }).catch(() => undefined)
        const again = await a.service.sendInput(session.id, { text: 'do the work', client: 'clim' })
        expect(again.submitted).toBe(true)
        expect(a.writes).toEqual([])
    })

    test('a bot, a remote session and another agent keep the typed way', async () => {
        const a = app(false)
        for (const over of [{ bot: 'june' }, { command: 'agy' }]) {
            const opened = await a.open(over)
            expect(opened.promptSent, JSON.stringify(over)).toBe(true)
            expect(typedText(a.writes.splice(0)), JSON.stringify(over)).toHaveLength(1)
        }
    })
})
