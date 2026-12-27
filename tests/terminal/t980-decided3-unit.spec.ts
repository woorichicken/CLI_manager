import { test, expect } from '@playwright/test'
import Module from 'module'
import { chatMacs, openOnMac } from '../../src/main/chatMacs'
import { interruptShellProgram, readShellFront, sendShellLine, type ShellLineDeps } from '../../src/main/shellLine'
import { applySettingsPatch } from '../../src/main/settingsApi'
import { RemoteHostStore } from '../../src/main/RemoteHostStore'
import { macMentionTrigger, macMenuQuery, macSessionName, readMacMention, type ChatMac } from '../../src/shared/macMention'
import { readRemoteHosts } from '../../src/shared/remoteHosts'
import { sameFront, shellLineProblem } from '../../src/shared/shellLine'
import { macChoices } from '../../src/renderer/src/components/ChatView/pluginChoices'
import { startsMapDrag } from '../../src/renderer/src/components/Map/useMapDrag'
import type { UserSettings } from '../../src/shared/types'

// TerminalManager loads node-pty at import, built for Electron's ABI
const loader = Module as unknown as { _load(request: string, parent: unknown, isMain: boolean): unknown }
const load = loader._load
loader._load = function (request, parent, isMain) {
    return request === 'node-pty' ? {} : load.call(this, request, parent, isMain)
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
loader._load = load

/** T980 — a line for a shell, dragging the Map, `&Mini …` (855de93e · f08ae18b · 63b0b7c9), without Electron. */

const mac = (name: string, more: Partial<ChatMac> = {}): ChatMac => ({ id: `h-${name}`, name, enabled: true, folder: '~', agent: 'Claude Code', ...more })

test.describe('T980 &Mac', () => {
    const macs = [mac('Mini'), mac('Mini 2'), mac('맥북'), mac('Off', { enabled: false })]

    test('only a message that opens with a host name goes there; the longest name wins', () => {
        expect(readMacMention('&Mini fix the build', '&', macs)).toMatchObject({ kind: 'mac', mac: { name: 'Mini' }, task: 'fix the build', typed: '&Mini' })
        expect(readMacMention('  &mini 2 run it\nand tell me', '&', macs)).toMatchObject({ mac: { name: 'Mini 2' }, task: 'run it\nand tell me', typed: '&mini 2' })
        expect(readMacMention('&맥북 빌드해줘', '&', macs)).toMatchObject({ mac: { name: '맥북' }, task: '빌드해줘' })
        expect(readMacMention('&Mini', '&', macs)).toMatchObject({ kind: 'mac', task: '' })
        expect(readMacMention('look at &Mini', '&', macs)).toBeNull()
        expect(readMacMention('&Minimal change', '&', macs)).toEqual({ kind: 'unknown', name: 'Minimal' })
        expect(readMacMention('&off do it', '&', macs)).toEqual({ kind: 'off', name: 'Off' })
        expect(readMacMention('& then', '&', macs)).toBeNull()
        expect(readMacMention('&Mini go', null, macs)).toBeNull()
        expect(readMacMention('&Mini go', '&', [])).toBeNull()
        expect(readMacMention('^Mini go', '^', macs)).toMatchObject({ kind: 'mac', task: 'go' })
    })

    test('the menu opens on the first character only, and lists hosts that are on', () => {
        expect(macMenuQuery('&mi', 3, '&')).toEqual({ query: 'mi', start: 0 })
        expect(macMenuQuery('&mini go', 8, '&')).toBeNull()
        expect(macMenuQuery('a &mi', 5, '&')).toBeNull()
        expect(macChoices(macs, 'MINI', '&').map((choice) => choice.mac.name)).toEqual(['Mini', 'Mini 2'])
        expect(macChoices(macs, '', '&').map((choice) => choice.mac.name)).not.toContain('Off')
    })

    test('the setting: on with & by default, a symbol outside the list falls back, the API checks both', () => {
        expect(macMentionTrigger(undefined)).toBe('&')
        expect(macMentionTrigger({ trigger: '^' })).toBe('^')
        expect(macMentionTrigger({ trigger: '/' })).toBe('&')
        expect(macMentionTrigger({ enabled: false, trigger: '^' })).toBeNull()
        const settings = {} as UserSettings
        expect(applySettingsPatch(settings, { macMention: { trigger: '%' } })).toMatchObject({ ok: true, next: { macMention: { trigger: '%' } } })
        expect(applySettingsPatch(settings, { macMention: { trigger: '@' } })).toMatchObject({ ok: false, status: 400 })
    })

    test("a session name is the task's first line, never half a letter", () => {
        expect(macSessionName('fix  the build\nplease')).toBe('fix the build')
        const family = '👨‍👩‍👧‍👦'
        expect(macSessionName(family.repeat(50))).toBe(`${family.repeat(39)}…`)
    })

    test('a host keeps its own agent; an unknown one is refused or dropped', () => {
        let saved: unknown = []
        const store = new RemoteHostStore({ get: () => saved, set: (_key, value) => { saved = value } })
        const added = store.add({ name: 'Mini', target: 'mini', agent: 'codex', claudeAccount: { mode: 'aswap' } })
        expect(added).toMatchObject({ ok: true, host: { agent: 'codex' } })
        const id = store.list()[0].id
        expect(chatMacs(store.list(), 'claude')[0]).toEqual({ id, name: 'Mini', enabled: true, folder: '~', agent: 'Codex' })
        expect(store.update(id, { name: 'Mini' })).toMatchObject({ host: { agent: 'codex' } })
        expect(store.update(id, { agent: 'vim' })).toEqual({ ok: false, error: 'bad_agent' })
        store.update(id, { agent: '', defaultCwd: '~/work' })
        expect(store.list()[0].agent).toBeUndefined()
        expect(chatMacs(store.list(), 'claude')[0]).toMatchObject({ agent: 'Claude Code', folder: '~/work', account: 'follows aswap' })
        expect(chatMacs(store.list(), 'agy')[0].agent).toBe('Antigravity')
        expect(readRemoteHosts([{ id: 'a', name: 'A', target: 'a', agent: 'rm -rf' }])[0].agent).toBeUndefined()
    })

    test("opened as the person's own, under the chat's session; the words are kept only when they were not typed", async () => {
        const hosts = readRemoteHosts([{ id: 'h', name: 'Mini', target: 'mini', enabled: true }])
        const asked: any[] = []
        const closed: string[] = []
        let failure: string | null = null
        const run = (answer: object, task = 'fix it') => openOnMac('chat', 'h', task, {
            hosts: () => hosts, mainAgent: () => 'codex', workspaceOf: (id) => (id === 'chat' ? 'ws' : undefined),
            open: async (input) => { asked.push(input); return { session: { id: 'new', name: 'fix it' }, terminalStarted: true, promptSent: false, ...answer } as any },
            startFailure: () => failure, refusal: () => failure, close: (id) => { closed.push(id) }
        })
        expect(await run({ promptSent: true })).toEqual({ status: 'opened', sessionId: 'new', name: 'fix it', message: 'sent' })
        expect(asked[0]).toMatchObject({ workspaceId: 'ws', host: 'h', command: 'codex', prompt: 'fix it', aiMark: false, byPerson: true, openedFrom: 'chat', focus: false })
        expect(asked[0].caller).toBeUndefined()
        expect(await run({ note: 'It asks a question.' })).toMatchObject({ message: 'held' })
        expect(await run({ promptTyped: true })).toMatchObject({ message: 'unsure' })
        expect(await run({ promptRefused: { status: 409, code: 'x', message: 'x', written: true } })).toMatchObject({ message: 'unsure' })
        expect(await run({}, '  ')).toMatchObject({ status: 'rejected' })
        expect(asked).toHaveLength(4)
        expect(closed).toEqual([])
        failure = 'could not reach mini'
        expect(await run({ note: 'dropped before it was typed' })).toMatchObject({ status: 'opened', message: 'held', why: 'could not reach mini' })
        expect(closed).toEqual([])
        // nothing started there: no session is left, and the words go back with the reason
        expect(await run({ terminalStarted: false })).toEqual({ status: 'rejected', message: 'could not reach mini.' })
        failure = null
        expect(await run({ terminalStarted: false })).toMatchObject({ status: 'rejected', message: expect.stringContaining('did not start') })
        expect(closed).toEqual(['new', 'new'])
    })
})

interface Screen { front: 'shell' | 'unknown' | 'none' | { name: string }; rows: string[]; whole?: boolean; exited?: boolean; held?: boolean; refusal?: string; shared?: boolean; notStarted?: string; lost?: boolean; leftOut?: boolean }

function terminal(screen: Screen): { deps: ShellLineDeps; keys: () => string; screen: Screen } {
    let keys = ''
    return {
        screen,
        keys: () => keys,
        deps: {
            terminals: {
                hasTerminal: () => true,
                frontProgram: async () => (typeof screen.front === 'object' ? { kind: 'program', name: screen.front.name, group: 7 } : { kind: screen.front }),
                mayHoldLine: () => screen.held === true,
                sharesKeyboard: () => screen.shared === true,
                startFailure: () => screen.notStarted ?? null,
                awaitsNewShell: () => screen.lost === true,
                writeInput: (_id, data) => { keys += data; return true },
                heldRefused: async () => (screen.leftOut ? 'updating' : null)
            },
            mirror: {
                has: () => true, flush: async () => undefined, hasExited: () => screen.exited === true,
                usesWholeScreen: () => screen.whole === true, rowsToCursor: (_id, count) => screen.rows.slice(-count), lineToCursor: () => screen.rows.at(-1) ?? '', size: () => ({ cols: 80, rows: 24 })
            },
            refusal: () => screen.refusal ?? null,
            inLane: (_id, work) => work(),
            mask: { homeDir: '/Users/someone', username: 'someone' }
        }
    }
}

test.describe('T980 a line for a shell', () => {
    test('what a line would do: a command, input, a password, nothing', async () => {
        const front = (screen: Screen) => readShellFront('s', terminal(screen).deps)
        expect(await front({ front: 'shell', rows: ['~ % '] })).toEqual({ kind: 'shell' })
        expect(await front({ front: { name: 'node' }, rows: ['> '] })).toEqual({ kind: 'program', name: 'node' })
        expect(await front({ front: { name: 'sudo' }, rows: ['$ sudo ls', 'Password:'] })).toEqual({ kind: 'secret', prompt: 'Password:' })
        expect(await front({ front: 'shell', rows: ['Enter password: '] })).toEqual({ kind: 'secret', prompt: 'Enter password:' })
        expect(await front({ front: { name: 'vim' }, rows: ['~'], whole: true })).toEqual({ kind: 'fullscreen', name: 'vim' })
        expect(await front({ front: 'shell', rows: [], exited: true })).toMatchObject({ kind: 'closed' })
        expect(await front({ front: 'shell', rows: [], refusal: "Can't reach Mini" })).toEqual({ kind: 'closed', reason: "Can't reach Mini" })
    })

    test('typed key by key, then Enter; control characters and several lines never go', async () => {
        const t = terminal({ front: 'shell', rows: ['~ % '] })
        expect(await sendShellLine('s', { text: 'echo 한글', front: { kind: 'shell' } }, t.deps)).toEqual({ status: 'sent' })
        expect(t.keys()).toBe('echo 한글\r')
        expect(await sendShellLine('s', { text: 'a\nb', front: { kind: 'shell' } }, t.deps)).toMatchObject({ reason: 'bad_line' })
        expect(shellLineProblem('a\tb')).not.toBeNull()
        expect(t.keys()).toBe('echo 한글\r')

        const updating = terminal({ front: 'shell', rows: ['me@mac ~ % '], leftOut: true })
        expect(await sendShellLine('s', { text: 'ls', front: { kind: 'shell' } }, updating.deps), 'its Enter did not go in').toMatchObject({ status: 'rejected', reason: 'failed' })
        const asked = terminal({ front: { name: 'sudo' }, rows: ['Password:'], leftOut: true })
        const front = await readShellFront('s', asked.deps)
        expect(front.kind).toBe('secret')
        expect(await sendShellLine('s', { text: 'pw', front }, asked.deps), 'nor did the password').toMatchObject({ status: 'rejected', reason: 'failed' })
    })

    test('nothing is typed when something else reads the line by now', async () => {
        const gone = terminal({ front: 'shell', rows: ['~ % '] })
        expect(await sendShellLine('s', { text: 'hunter2', front: { kind: 'secret', prompt: 'Password:' } }, gone.deps)).toMatchObject({ reason: 'changed' })
        expect(await sendShellLine('s', { text: 'y', front: { kind: 'program', name: 'npm' } }, gone.deps)).toMatchObject({ reason: 'changed' })
        const asks = terminal({ front: { name: 'sudo' }, rows: ['Password:'] })
        expect(await sendShellLine('s', { text: 'ls', front: { kind: 'shell' } }, asks.deps)).toMatchObject({ reason: 'changed' })
        const vim = terminal({ front: { name: 'vim' }, rows: ['~'], whole: true })
        expect(await sendShellLine('s', { text: 'ls', front: { kind: 'shell' } }, vim.deps)).toMatchObject({ reason: 'closed' })
        expect(gone.keys() + asks.keys() + vim.keys()).toBe('')
    })

    test('words already on the line are shown, and cleared only when asked', async () => {
        const t = terminal({ front: 'shell', rows: ['/Users/someone % rm -rf '], held: true })
        const refused = await sendShellLine('s', { text: 'build', front: { kind: 'shell' } }, t.deps)
        expect(refused).toMatchObject({ reason: 'line_busy' })
        expect((refused as { held: string }).held).toContain('rm -rf')
        expect((refused as { held: string }).held).not.toContain('someone')
        expect(t.keys()).toBe('')
        expect(await sendShellLine('s', { text: 'ls', front: { kind: 'shell' }, clear: true }, t.deps)).toEqual({ status: 'sent' })
        expect(t.keys()).toBe('\x15ls\r')
    })

    test('words another Mac typed are read off the screen, where another Mac can type', async () => {
        const send = async (screen: Partial<Screen>) => {
            const t = terminal({ front: 'unknown', rows: ['shop % rm -rf '], shared: true, ...screen })
            const front = await readShellFront('s', t.deps)
            return { result: await sendShellLine('s', { text: 'ls', front }, t.deps), keys: t.keys() }
        }
        expect(await send({})).toMatchObject({ result: { reason: 'line_busy', held: 'shop % rm -rf' }, keys: '' })
        expect(await send({ front: 'shell' })).toMatchObject({ result: { reason: 'line_busy' }, keys: '' })
        // only this Mac types here: what it typed is counted, the screen is not guessed at
        expect(await send({ shared: false })).toMatchObject({ result: { status: 'sent' }, keys: 'ls\r' })
        for (const prompt of ['shop % ', '~/a > src > ', '➜  shop git:(main) ✗ ', 'Name: ', '']) {
            expect(await send({ rows: [prompt] }), prompt).toMatchObject({ result: { status: 'sent' }, keys: 'ls\r' })
        }
        for (const line of ['❯ git push', 'db=# select 1', '>>> x = 1', '# reboot']) expect(await send({ rows: [line] }), line).toMatchObject({ keys: '' })
    })

    test('words typed before the app started again are read off the screen of a terminal the daemon kept', async () => {
        const shares = (owner: string | undefined): boolean => TerminalManager.prototype.sharesKeyboard.call({ remotePtys: new Map(), foreignPtys: new Set(), daemonHostsOthers: false, terminals: new Map([['s', { owner }]]) } as never, 's')
        expect([shares('daemon'), shares(undefined)]).toEqual([true, false])
        const t = terminal({ front: 'shell', rows: ['~ % rm -rf ~/proj'], shared: shares('daemon') })
        expect(await sendShellLine('s', { text: 'ls', front: { kind: 'shell' } }, t.deps)).toMatchObject({ reason: 'line_busy', held: '~ % rm -rf ~/proj' })
        expect(t.keys()).toBe('')
    })

    test('a shell that never started, or was lost, says so instead of «ended»', async () => {
        const reason = async (screen: Partial<Screen>) => (await readShellFront('s', terminal({ front: 'none', rows: [], ...screen }).deps) as { reason: string }).reason
        expect(await reason({ notStarted: 'CLI Manager on mini is an older version — update it there', refusal: 'ssh fails to connect', lost: true })).toContain('older version')
        expect(await reason({ lost: true, exited: true })).toContain('press Enter')
        expect(await reason({ exited: true })).toBe('The shell has ended.')
    })

    test('⌃C goes to a program, not to a prompt', async () => {
        const node = terminal({ front: { name: 'node' }, rows: [''] })
        expect(await interruptShellProgram('s', node.deps)).toBe(true)
        expect(node.keys()).toBe('\x03')
        const shell = terminal({ front: 'shell', rows: ['% '] })
        expect(await interruptShellProgram('s', shell.deps)).toBe(false)
        expect(shell.keys()).toBe('')
        expect(sameFront({ kind: 'program', name: 'a' }, { kind: 'program', name: 'b' })).toBe(false)
    })
})

test('T980 a drag starts on the empty map only', () => {
    const body = { getBoundingClientRect: () => ({ left: 100, top: 50 }), clientWidth: 600, clientHeight: 400 } as unknown as HTMLElement
    const at = (more: object = {}, onPill = false) => startsMapDrag({ button: 0, ctrlKey: false, pointerType: 'mouse', clientX: 300, clientY: 200, target: { closest: () => (onPill ? {} : null) } as any, ...more }, body)
    expect(at()).toBe(true)
    expect(at({}, true)).toBe(false)
    expect(at({ button: 2 })).toBe(false)
    expect(at({ ctrlKey: true })).toBe(false)
    expect(at({ pointerType: 'touch' })).toBe(false)
    expect(at({ clientX: 705 })).toBe(false)
    expect(at({ clientY: 455 })).toBe(false)
})
