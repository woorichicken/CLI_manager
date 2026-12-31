import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { remoteApiPath, RemoteControlApi } from '../../src/main/RemoteControlApi'
import { applySettingsPatch } from '../../src/main/settingsApi'
import { DEFAULT_QUICK_REPLIES, mergeEditedList } from '../../src/shared/conversation'
import { actionUsing, sameChord, shortcutMatches } from '../../src/shared/shortcutKeys'
import { DEFAULT_CONTROL_API, DEFAULT_SHORTCUTS, effectiveShortcuts, withChangedSettings, type KeyBinding, type UserSettings } from '../../src/shared/types'
import { sandbox } from './fixtures/fake-ssh-host'

/**
 * T990 — quick replies and keyboard shortcuts through the Control API: read, add, change, remove and reorder one at a
 * time, refused where the screen refuses, the rest of Settings › Chat locked, and an open Settings window keeps what the
 * person typed beside it. Electron-free.
 */

const chord = (modifiers: KeyBinding['modifiers'], code: string): { modifiers: KeyBinding['modifiers']; code: string } => ({ modifiers, code })

interface Fixture {
    service: ControlApiService
    saved: { settings: UserSettings | undefined }
    commits: string[][]
}

function make(initial?: Partial<UserSettings>, more: Partial<ControlApiDeps> = {}): Fixture {
    const saved = { settings: initial as UserSettings | undefined }
    const commits: string[][] = []
    const data: Record<string, unknown> = { workspaces: [] }
    const quiet = new Proxy({}, { get: () => () => false })
    const service = new ControlApiService({
        store: { get: (key: string) => (key === 'settings' ? saved.settings : data[key]), set: (key: string, value: unknown) => void (data[key] = value) },
        terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
        mirror: quiet,
        broadcast: () => {},
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists: quiet,
        remoteHosts: () => [],
        settings: {
            get: () => saved.settings,
            commit: (next: UserSettings, changed: string[]) => {
                saved.settings = next
                commits.push(changed)
            }
        },
        ...more
    } as unknown as ControlApiDeps)
    return { service, saved, commits }
}

function refusal(run: () => unknown): { status: number; code: string; message: string; details?: Record<string, unknown> } {
    try {
        run()
    } catch (error) {
        const { status, code, message, details } = error as { status: number; code: string; message: string; details?: Record<string, unknown> }
        return { status, code, message, details }
    }
    throw new Error('the call did not refuse')
}

async function refusalLater(run: () => Promise<unknown>): Promise<ReturnType<typeof refusal>> {
    const error = await run().then(() => null, (reason: unknown) => reason)
    return refusal(() => { if (error) throw error })
}

const texts = (service: ControlApiService): string[] => service.quickReplies().quickReplies.map((reply) => reply.text)

test.describe('T990 quick replies', () => {
    test('a Mac that never saved a list reads the app\'s own four, which its phones do not show', () => {
        const { service } = make()
        expect(texts(service)).toEqual(DEFAULT_QUICK_REPLIES)
        expect(service.quickReplies()).toMatchObject({ shownInChat: false, shownOnPhones: false, max: 8 })
    })

    test('add, change, move and remove touch one reply; the colour goes with its reply', () => {
        const { service, saved } = make({ chat: { quickReplies: ['continue', 'merge'], quickReplyColors: { merge: 'green' }, dictationLog: true } })
        const added = service.addQuickReply({ text: '  ship it ', color: 'red', index: 0 })
        expect(added.quickReply).toMatchObject({ text: 'ship it', color: 'red' })
        expect(texts(service)).toEqual(['ship it', 'continue', 'merge'])
        expect(added.shownOnPhones).toBe(true)

        const merge = service.quickReplies().quickReplies[2]
        const renamed = service.updateQuickReply(merge.id, { text: 'merge now' })
        expect(renamed.quickReply).toMatchObject({ text: 'merge now', color: 'green' })
        expect(renamed.quickReply.id).not.toBe(merge.id)
        expect(refusal(() => service.updateQuickReply(merge.id, { color: 'blue' })), 'the old id names nothing now').toMatchObject({ status: 404, code: 'quick_reply_not_found' })

        service.updateQuickReply('merge now', { index: 0 })
        expect(texts(service)).toEqual(['merge now', 'ship it', 'continue'])
        service.updateQuickReply('ship it', { color: null })
        service.removeQuickReply('continue')
        expect(saved.settings?.chat).toEqual({ quickReplies: ['merge now', 'ship it'], quickReplyColors: { 'merge now': 'green' }, dictationLog: true })
        service.removeQuickReply('merge now')
        const empty = service.removeQuickReply('ship it')
        expect(empty).toMatchObject({ quickReplies: [], shownOnPhones: false })
        expect(saved.settings?.chat?.quickReplies, 'empty is a choice, not the default').toEqual([])
    })

    test('two callers who each read the same list both keep their reply', () => {
        const { service } = make({ chat: { quickReplies: ['a'] } })
        const first = service.quickReplies().quickReplies[0].id
        service.addQuickReply({ text: 'from the MacBook', index: 0 })
        service.updateQuickReply(first, { text: 'A' })
        service.addQuickReply({ text: 'from june' })
        expect(texts(service)).toEqual(['from the MacBook', 'A', 'from june'])
    })

    test('refused as the screen would not save it, and nothing is written', () => {
        const full = Array.from({ length: 8 }, (_, i) => `r${i}`)
        const { service, commits } = make({ chat: { quickReplies: full } })
        expect(refusal(() => service.addQuickReply({ text: 'ninth' }))).toMatchObject({ status: 409, code: 'quick_replies_full' })
        expect(refusal(() => service.addQuickReply({ text: 'r3' }))).toMatchObject({ status: 409, code: 'quick_reply_exists' })
        expect(refusal(() => service.updateQuickReply('r1', { text: 'r2' }))).toMatchObject({ status: 409, code: 'quick_reply_exists' })
        for (const body of [{}, { text: ' ' }, { text: 'a\nb' }, { text: 5 }, { color: 'orange' }, { index: 8 }, { index: -1 }, { index: 1.5 }, { colour: 'red' }, null, ['x']]) {
            expect(refusal(() => service.updateQuickReply('r1', body)), JSON.stringify(body)).toMatchObject({ status: 400, code: 'bad_request' })
        }
        expect(commits).toEqual([])
    })

    test('colouring one of the app\'s own replies does not make the list the person\'s', () => {
        const { service, saved } = make()
        service.updateQuickReply('yes', { color: 'green' })
        expect(saved.settings?.chat).toEqual({ quickReplyColors: { yes: 'green' } })
        expect(service.quickReplies().shownOnPhones).toBe(false)
    })

    test('the same reply has the same id on another Mac, and an id passes through /v1/hosts/<host>/api', () => {
        const text = 'a/b 진행 \\ 100%'
        const one = make().service.addQuickReply({ text }).quickReply.id
        const two = make({ chat: { quickReplies: [] } }).service.addQuickReply({ text }).quickReply.id
        expect(one).toBe(two)
        expect(remoteApiPath(`/v1/quick-replies/${one}`)).toBe(`/v1/quick-replies/${one}`)
        expect(remoteApiPath(`/v1/quick-replies/${encodeURIComponent(text)}`), 'why an id is needed').toBeNull()
        expect(remoteApiPath('/v1/keyboard-shortcuts/toggleSidebar')).toBe('/v1/keyboard-shortcuts/toggleSidebar')
    })
})

test.describe('T990 PATCH /v1/settings chat', () => {
    test('a whole list copied from another Mac, with its colours and the Chat switch', () => {
        const current = { chat: { quickReplies: ['old', 'keep'], quickReplyColors: { old: 'red', keep: 'blue' }, enterSends: false } } as unknown as UserSettings
        const result = applySettingsPatch(current, { chat: { quickReplies: ['keep', 'new', ' new ', ''], showQuickReplies: true } })
        expect(result.ok && result.next.chat).toEqual({ quickReplies: ['keep', 'new'], quickReplyColors: { keep: 'blue' }, showQuickReplies: true, enterSends: false })
        const back = applySettingsPatch(current, { chat: { quickReplies: null } })
        expect(back.ok && back.next.chat).toEqual({ enterSends: false })
        expect(applySettingsPatch(current, { chat: { quickReplyColors: { typo: 'red' } } })).toMatchObject({ ok: false, status: 400, code: 'bad_setting' })
        expect(applySettingsPatch(current, { chat: { quickReplyColors: { keep: 'orange' } } })).toMatchObject({ ok: false, status: 400, code: 'bad_setting' })
        expect(applySettingsPatch(current, { chat: { quickReplies: Array.from({ length: 9 }, (_, i) => `r${i}`) } })).toMatchObject({ ok: false, status: 400 })
    })

    test('every other field of Settings › Chat stays locked, and one in the patch refuses all of it', async () => {
        const source = fs.readFileSync(path.join(__dirname, '../../src/shared/conversation.ts'), 'utf8')
        const body = /export interface ChatPreferences \{([\s\S]*?)\n\}/.exec(source)![1]
        const fields = [...body.matchAll(/^ {4}([A-Za-z]+)\??:/gm)].map((match) => match[1])
        expect(fields).toContain('dictationLogAudio')
        const { service, commits } = make({ chat: { dictationLog: false } })
        const open = ['showQuickReplies', 'quickReplies', 'quickReplyColors', 'messageVisibility', 'hideRules']
        for (const field of fields.filter((name) => !open.includes(name))) {
            for (const value of [true, null, 'dim']) {
                const said = await refusalLater(() => service.updateSettings({ portMonitorEnabled: false, chat: { quickReplies: ['x'], [field]: value } }))
                expect(said, `${field} ${value}`).toMatchObject({ status: 403, code: 'setting_locked', details: { key: `chat.${field}` } })
            }
        }
        expect(await refusalLater(() => service.updateSettings({ chat: null }))).toMatchObject({ status: 403, code: 'setting_locked' })
        expect(commits).toEqual([])
        const view = await service.getSettings()
        expect(view.settings.chat, 'the switch, as before — never what was heard').toEqual({ dictationLog: false })
        expect(Object.keys(view.keys.chat.lockedFields ?? {}).sort()).toEqual(fields.filter((name) => !open.includes(name)).sort())
    })
})

test.describe('T990 keyboard shortcuts', () => {
    test('one action set, read back and put back to its default; the others are not frozen into the store', () => {
        const { service, saved, commits } = make()
        const { shortcut } = service.setKeyboardShortcut('closeOtherTabs', chord(['shift', 'mod'], 'U'))
        expect(shortcut).toMatchObject({ action: 'closeOtherTabs', label: 'Close Other Tabs', binding: { key: 'U', modifiers: ['mod', 'shift'], code: 'u' }, default: null, changed: true })
        expect(saved.settings?.keyboard).toEqual({ scrollShortcuts: true, showScrollButtons: true, shortcuts: { closeOtherTabs: { key: 'U', modifiers: ['mod', 'shift'], code: 'u' } } })
        service.setKeyboardShortcut('toggleSidebar', chord(['mod', 'alt'], 'b'))
        expect(service.keyboardShortcuts().shortcuts.filter((row) => row.changed).map((row) => row.action).sort()).toEqual(['closeOtherTabs', 'toggleSidebar'])
        expect(service.setKeyboardShortcut('toggleSidebar', null).shortcut).toMatchObject({ binding: DEFAULT_SHORTCUTS.toggleSidebar, changed: false })
        service.setKeyboardShortcut('closeOtherTabs', null)
        expect(saved.settings?.keyboard?.shortcuts).toBeUndefined()
        const before = commits.length
        service.setKeyboardShortcut('closeOtherTabs', null)
        expect(commits.length, 'already the default: nothing saved').toBe(before)
    })

    test('refuses an unknown action and every chord the screen does not record', () => {
        const { service, commits } = make()
        expect(refusal(() => service.setKeyboardShortcut('toString', chord(['mod'], 'u')))).toMatchObject({ status: 404, code: 'unknown_shortcut' })
        expect(refusal(() => service.keyboardShortcut('nope'))).toMatchObject({ status: 404, code: 'unknown_shortcut' })
        const bad: unknown[] = [chord([], 'u'), { modifiers: ['ctrl'], code: 'u' }, chord(['mod'], 'Escape'), chord(['mod'], 'Shift'), chord(['mod'], 'PageUpp'), chord(['mod'], ''), { code: 'u' }, { modifiers: ['mod'] }, { modifiers: ['mod'], code: 'u', chord: 'x' }, 'mod+u', undefined]
        for (const binding of bad) expect(refusal(() => service.setKeyboardShortcut('closeOtherTabs', binding)), JSON.stringify(binding)).toMatchObject({ status: 400, code: 'bad_shortcut' })
        expect(refusal(() => service.setKeyboardShortcut('closeOtherTabs', { modifiers: ['ctrl'], code: 'u' })).message).toContain('terminal')
        expect(commits).toEqual([])
    })

    test('refuses keys another action has and names it — a default, ⇧} for ⇧], and a default taken meanwhile', () => {
        const { service } = make()
        expect(refusal(() => service.setKeyboardShortcut('closeOtherTabs', chord(['mod'], 'b')))).toMatchObject({ status: 409, code: 'shortcut_in_use', details: { usedBy: 'toggleSidebar' } })
        expect(refusal(() => service.setKeyboardShortcut('closeOtherTabs', chord(['mod', 'shift'], '}')))).toMatchObject({ status: 409, details: { usedBy: 'nextWorkspace' } })
        service.setKeyboardShortcut('toggleSidebar', chord(['mod', 'alt'], 'b'))
        service.setKeyboardShortcut('closeOtherTabs', chord(['mod'], 'b'))
        const back = refusal(() => service.setKeyboardShortcut('toggleSidebar', null))
        expect(back).toMatchObject({ status: 409, code: 'shortcut_in_use', details: { usedBy: 'closeOtherTabs' } })
        expect(back.message).toContain('Close Other Tabs')
    })

    test('one PATCH swaps two actions; a clash inside it, or with an action beside it, writes nothing', async () => {
        const swap = applySettingsPatch(undefined, { keyboard: { shortcuts: { toggleSidebar: chord(['mod'], 'j'), toggleMemo: chord(['mod'], 'b') } } })
        expect(swap.ok && effectiveShortcuts(swap.next.keyboard?.shortcuts)).toMatchObject({ toggleSidebar: { code: 'j' }, toggleMemo: { code: 'b' } })
        const { service, commits } = make()
        for (const shortcuts of [{ toggleSidebar: chord(['mod'], 'u'), toggleMemo: chord(['mod'], 'u') }, { toggleSidebar: chord(['mod'], 'u'), closeAllTabs: chord(['mod'], 't') }, { nope: null }]) {
            expect(await refusalLater(() => service.updateSettings({ keyboard: { shortcuts } })), JSON.stringify(shortcuts)).toMatchObject({ status: 400, code: 'bad_setting', details: { key: 'keyboard' } })
        }
        expect(commits).toEqual([])
    })

    test('everything one Mac has, sent to another, makes them the same — unbound actions too', () => {
        const from = make({ keyboard: { scrollShortcuts: false, showScrollButtons: true, shortcuts: { ...DEFAULT_SHORTCUTS, toggleMemo: { key: '}', modifiers: ['mod', 'shift', 'alt'], code: '}' }, clearSession: { key: '', modifiers: [], code: '' } } } }).service
        const to = make({ keyboard: { scrollShortcuts: true, showScrollButtons: false, shortcuts: { closeTab: { key: 'Y', modifiers: ['mod'], code: 'y' } } as never } }).service
        const source = from.keyboardShortcuts()
        to.updateSettings({
            keyboard: {
                scrollShortcuts: source.scrollShortcuts,
                showScrollButtons: source.showScrollButtons,
                shortcuts: Object.fromEntries(source.shortcuts.map((row) => [row.action, row.binding ?? { modifiers: [], code: '' }]))
            }
        })
        expect(to.keyboardShortcuts()).toEqual(source)
    })

    test('the screen\'s own check: the press itself tells ⇧} is ⇧], on any keyboard', () => {
        const press = { key: '}', code: 'BracketRight', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }
        const recorded: KeyBinding = { key: '}', modifiers: ['mod', 'shift'], code: '}' }
        expect(actionUsing(DEFAULT_SHORTCUTS, 'closeOtherTabs', (existing) => sameChord(existing, recorded))).toBeNull()
        expect(actionUsing(DEFAULT_SHORTCUTS, 'closeOtherTabs', (existing) => sameChord(existing, recorded) || shortcutMatches(press, existing, true))).toBe('nextWorkspace')
    })
})

test.describe('T990 an open Settings window', () => {
    const follow = (loaded: Partial<UserSettings>, edited: Partial<UserSettings>, patch: Record<string, unknown>): UserSettings => {
        const result = applySettingsPatch(loaded as UserSettings, patch)
        if (!result.ok) throw new Error(result.message)
        return withChangedSettings(edited as UserSettings, result.next, result.changed, result.previous)
    }

    test('a reply typed in the window and one added by the API both stay, with both colours', () => {
        const loaded = { chat: { quickReplies: ['a', 'b'], quickReplyColors: { a: 'red' as const } } }
        const edited = { chat: { quickReplies: ['a', 'b', 'typed'], quickReplyColors: { a: 'red' as const, typed: 'blue' as const }, enterSends: false } }
        expect(follow(loaded, edited, { chat: { quickReplies: ['new', 'a', 'b'], quickReplyColors: { new: 'teal', a: 'green' } } }).chat).toEqual({
            quickReplies: ['new', 'a', 'b', 'typed'],
            quickReplyColors: { new: 'teal', a: 'green', typed: 'blue' },
            enterSends: false
        })
        expect(follow({}, {  chat: { pinLastMessage: true } }, { chat: { showQuickReplies: true } }).chat).toEqual({ pinLastMessage: true, showQuickReplies: true })
    })

    test('a list changed on both sides: removals and additions count from either, the side that reordered decides the order', () => {
        const before = ['a', 'b', 'c']
        expect(mergeEditedList(before, ['a', 'c'], before)).toEqual(['a', 'c'])
        expect(mergeEditedList(['c', 'a', 'b'], ['a', 'b', 'c', 'd'], before)).toEqual(['c', 'd', 'a', 'b'])
        expect(mergeEditedList(['a', 'B', 'c'], ['c', 'a', 'b'], before)).toEqual(['c', 'a', 'B'])
        expect(mergeEditedList(['a', 'b', 'c', 'x'], ['b', 'c'], before)).toEqual(['b', 'c', 'x'])
    })

    test('an unsaved key for one action stays when the API sets another; one the API gave away meanwhile does not', () => {
        const typed: KeyBinding = { key: 'U', modifiers: ['mod', 'shift'], code: 'u' }
        const edited = { keyboard: { scrollShortcuts: false, showScrollButtons: true, shortcuts: { ...DEFAULT_SHORTCUTS, closeOtherTabs: typed } } }
        const kept = follow({}, edited, { keyboard: { shortcuts: { closeAllTabs: chord(['mod', 'alt'], 'u') } } }).keyboard!
        expect(kept).toMatchObject({ scrollShortcuts: false, shortcuts: { closeOtherTabs: typed, closeAllTabs: { modifiers: ['mod', 'alt'], code: 'u' } } })
        const taken = follow({}, edited, { keyboard: { shortcuts: { closeAllTabs: typed } } }).keyboard!
        expect(effectiveShortcuts(taken.shortcuts)).toMatchObject({ closeAllTabs: { code: 'u' }, closeOtherTabs: { code: '' } })
        const loaded = { keyboard: { scrollShortcuts: true, showScrollButtons: true, shortcuts: { toggleMemo: typed } as never } }
        const reset = follow(loaded, { keyboard: { ...loaded.keyboard, shortcuts: { ...effectiveShortcuts({ toggleMemo: typed }), closeAllTabs: { key: 'Y', modifiers: ['mod'], code: 'y' } } } }, { keyboard: { shortcuts: { toggleMemo: null } } }).keyboard!
        expect(effectiveShortcuts(reset.shortcuts)).toMatchObject({ toggleMemo: { code: 'j' }, closeAllTabs: { code: 'y' } })
    })
})

test('T990 over HTTP and MCP: the same calls, the same refusals', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t990-'))
    const { service, saved } = make()
    const data: Record<string, unknown> = {}
    const server = new ControlApiServer({ service, store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }, appVersion: 't990', homeDir: home })
    const before = process.env.CLIMANAGER_HOME
    process.env.CLIMANAGER_HOME = home
    try {
        const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
        expect(state.running, state.error).toBe(true)
        const call = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
            const res = await fetch(state.url + route, { method, headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
            return { status: res.status, json: await res.json() }
        }
        const added = await call('POST', '/v1/quick-replies', { text: 'ship it', color: 'green' })
        expect(added).toMatchObject({ status: 201, json: { quickReply: { text: 'ship it', color: 'green' }, shownOnPhones: true } })
        const id = added.json.quickReply.id
        expect(await call('PATCH', `/v1/quick-replies/${id}`, { index: 0 })).toMatchObject({ status: 200 })
        expect(saved.settings?.chat?.quickReplies).toEqual(['ship it', ...DEFAULT_QUICK_REPLIES])
        expect((await call('DELETE', `/v1/quick-replies/${encodeURIComponent('retry')}`)).status).toBe(200)
        expect(await call('DELETE', '/v1/quick-replies/retry')).toMatchObject({ status: 404, json: { error: { code: 'quick_reply_not_found' } } })

        expect(await call('PATCH', '/v1/keyboard-shortcuts/closeOtherTabs', chord(['mod', 'shift'], 'u'))).toMatchObject({ status: 200, json: { shortcut: { changed: true } } })
        expect(await call('PATCH', '/v1/keyboard-shortcuts/closeAllTabs', chord(['mod', 'shift'], 'u'))).toMatchObject({ status: 409, json: { error: { code: 'shortcut_in_use', usedBy: 'closeOtherTabs' } } })
        expect(await call('DELETE', '/v1/keyboard-shortcuts/closeOtherTabs')).toMatchObject({ status: 200, json: { shortcut: { binding: null, changed: false } } })
        expect((await call('GET', '/v1/keyboard-shortcuts')).json.shortcuts).toHaveLength(Object.keys(DEFAULT_SHORTCUTS).length)

        const mcp = async (name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; text: string }> => {
            const answer = (await handleMcpBody(service, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }), 't990', 't990', new AbortController().signal)) as { result: { content: Array<{ text: string }>; isError?: boolean } }
            return { isError: answer.result.isError, text: answer.result.content[0].text }
        }
        expect(JSON.parse((await mcp('add_quick_reply', { text: 'merge', index: 0 })).text).quickReplies[0].text).toBe('merge')
        expect(JSON.parse((await mcp('update_quick_reply', { reply: 'ship it', color: 'none' })).text).quickReply.color).toBeNull()
        expect((await mcp('remove_quick_reply', { reply: 'gone' })).text).toContain('quick_reply_not_found')
        expect(JSON.parse((await mcp('list_quick_replies', {})).text).quickReplies.map((reply: { text: string }) => reply.text)).toEqual(['merge', 'ship it', 'continue', 'yes', 'no'])
        expect(await mcp('set_keyboard_shortcut', { action: 'closeAllTabs', modifiers: ['mod'], code: 'b' })).toMatchObject({ isError: true, text: expect.stringContaining('shortcut_in_use') })
        expect(JSON.parse((await mcp('set_keyboard_shortcut', { action: 'closeAllTabs', modifiers: ['mod', 'alt'], code: 'w' })).text).shortcut.binding).toEqual({ key: 'W', modifiers: ['mod', 'alt'], code: 'w' })
        expect(JSON.parse((await mcp('reset_keyboard_shortcut', { action: 'closeAllTabs' })).text).shortcut.changed).toBe(false)
        expect(JSON.parse((await mcp('list_keyboard_shortcuts', {})).text).scrollShortcuts).toBe(true)
    } finally {
        await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
        if (before === undefined) delete process.env.CLIMANAGER_HOME
        else process.env.CLIMANAGER_HOME = before
        fs.rmSync(home, { recursive: true, force: true })
    }
})

test('T990 this Mac makes another Mac\'s quick replies and shortcuts its own, through /v1/hosts/<host>/api', async () => {
    const box = sandbox({ tmux: false, apiForward: true })
    const hostHome = path.join(box.home, '.climanager')
    fs.mkdirSync(hostHome, { recursive: true })
    const host = make({ chat: { dictationLog: false } })
    const hostData: Record<string, unknown> = {}
    const hostServer = new ControlApiServer({ service: host.service, store: { get: (key: string) => hostData[key], set: (key: string, value: unknown) => void (hostData[key] = value) }, appVersion: 't990-host', homeDir: hostHome })
    const before = process.env.CLIMANAGER_HOME
    process.env.CLIMANAGER_HOME = hostHome
    const ssh = new RemoteControlApi({ sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'ssh-control'), thisMac: 'MacBook' })
    const here = make(
        { chat: { quickReplies: ['a/b 진행', 'merge'], quickReplyColors: { merge: 'green' }, showQuickReplies: true }, keyboard: { scrollShortcuts: true, showScrollButtons: true, shortcuts: { toggleSidebar: { key: 'U', modifiers: ['mod', 'shift'], code: 'u' } } as never } },
        { remoteHosts: () => [{ id: 'h-june', name: 'june', target: 'june', enabled: true }], remoteApi: (destination: string, label: string, request: unknown) => ssh.forward(destination, label, request as never) } as unknown as Partial<ControlApiDeps>
    )
    const onHost = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
        const answer = await here.service.forwardToHost('june', { method, path: route, body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)), contentType: 'application/json', client: 't990' })
        return { status: answer.status, json: JSON.parse(answer.body.toString('utf8')) }
    }
    try {
        const state = await hostServer.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
        expect(state.running, state.error).toBe(true)
        expect((await onHost('GET', '/v1/quick-replies')).json).toMatchObject({ shownOnPhones: false })

        const { quickReplies, shownInChat } = here.service.quickReplies()
        const { shortcuts, scrollShortcuts, showScrollButtons } = here.service.keyboardShortcuts()
        const copied = await onHost('PATCH', '/v1/settings', {
            chat: {
                quickReplies: quickReplies.map((reply) => reply.text),
                quickReplyColors: Object.fromEntries(quickReplies.flatMap((reply) => (reply.color ? [[reply.text, reply.color]] : []))),
                showQuickReplies: shownInChat
            },
            keyboard: { scrollShortcuts, showScrollButtons, shortcuts: Object.fromEntries(shortcuts.map((row) => [row.action, row.binding ?? { modifiers: [], code: '' }])) }
        })
        expect(copied, JSON.stringify(copied.json.error)).toMatchObject({ status: 200, json: { changed: ['keyboard', 'chat'] } })
        expect((await onHost('GET', '/v1/quick-replies')).json).toEqual({ quickReplies, shownInChat: true, shownOnPhones: true, max: 8, from: null })
        expect((await onHost('GET', '/v1/keyboard-shortcuts')).json.shortcuts).toEqual(shortcuts)
        expect(host.saved.settings?.chat?.dictationLog).toBe(false)

        expect((await onHost('PATCH', `/v1/quick-replies/${quickReplies[0].id}`, { color: 'red' })).status).toBe(200)
        expect((await onHost('DELETE', `/v1/quick-replies/${quickReplies[1].id}`)).json.quickReplies).toEqual([{ ...quickReplies[0], color: 'red' }])
        expect((await onHost('DELETE', '/v1/keyboard-shortcuts/toggleSidebar')).json.shortcut.changed).toBe(false)
    } finally {
        await hostServer.apply({ ...DEFAULT_CONTROL_API, enabled: false })
        if (before === undefined) delete process.env.CLIMANAGER_HOME
        else process.env.CLIMANAGER_HOME = before
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})
