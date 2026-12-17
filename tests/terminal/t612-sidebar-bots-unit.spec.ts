import { test, expect } from '@playwright/test'
import type { BotView } from '../../src/shared/bots'
import { botsShown, hiddenBotNames, playgroundShown, SHOW_BOTS_DEFAULT, SHOW_PLAYGROUND_DEFAULT, type TerminalSession, type UserSettings, type Workspace } from '../../src/shared/types'
import { applySettingsPatch, SETTING_RULES } from '../../src/main/settingsApi'
import { sessionsInSidebarOrder, sidebarWorkspaceOrder, type SidebarBotHomes } from '../../src/renderer/src/utils/sessionNavigation'
import {
    botHomePaths,
    botRowSessions,
    comparablePath,
    isBotHomeWorkspace,
    sidebarBots,
    withHiddenBot
} from '../../src/renderer/src/utils/bots'

/**
 * T612 — the sidebar's Bots section without Electron (PR 6 of the bots plan, 2026-12-18; decision 0027): which
 * workspace is a bot's home and where it goes in ⌘[ ]'s order (after the list, before the Playground, by bot name;
 * a hidden bot's home nowhere; a workspace that is no home where it was), the rows under a bot, the Playground off
 * unless turned on, and the two new settings through the API (`showBots`, `hiddenBots` — a bad name is 400).
 *
 * Fails on the code before this change: `SidebarBotHomes`, `playgroundShown` and the bot-home helpers do not exist.
 */

const session = (id: string, extra: Partial<TerminalSession> = {}): TerminalSession => ({ id, name: id, cwd: '/', ...extra } as TerminalSession)

function ws(id: string, path: string, extra: Partial<Workspace> = {}, sessions: TerminalSession[] = [session(`${id}-s`)]): Workspace {
    return { id, name: id, path, sessions, createdAt: 1, ...extra } as Workspace
}

const bot = (name: string, home: string): BotView => ({ name, home, sessionId: null, openItems: 0, needsYou: 0, memory: null })

const BOTS = [bot('scribe', '/b/scribe'), bot('alpha', '/b/alpha/'), bot('quiet', '/b/quiet')]
const workspaces: Workspace[] = [
    ws('home', '/Users/me', { isHome: true }),
    ws('one', '/p/one'),
    ws('scribe-home', '/b/scribe'),
    ws('two', '/p/two', { folderId: 'f1' }),
    ws('alpha-home', '/b/./alpha'),
    ws('quiet-home', '/b/quiet'),
    ws('play', '/tmp/play', { isPlayground: true }),
    ws('pinned', '/p/pinned', { isPinned: true })
]
const folders = [{ id: 'f1', name: 'F', isExpanded: true, createdAt: 1 }]

function homes(hidden: string[]): SidebarBotHomes {
    return { all: botHomePaths(BOTS), shown: sidebarBots(BOTS, hidden).map((b) => comparablePath(b.home)) }
}

test.describe('bot homes', () => {
    test('a path made comparable: dots, repeated and trailing slashes', () => {
        expect(comparablePath('/b/alpha/')).toBe('/b/alpha')
        expect(comparablePath('/b/./alpha')).toBe('/b/alpha')
        expect(comparablePath('//b//x/../alpha')).toBe('/b/alpha')
        expect(comparablePath('/')).toBe('/')
        const set = botHomePaths(BOTS)
        expect(isBotHomeWorkspace({ path: '/b/scribe/' }, set)).toBe(true)
        expect(isBotHomeWorkspace({ path: '/b/scribe-two' }, set)).toBe(false)
        expect(isBotHomeWorkspace({ path: '/b/scribe' }, new Set())).toBe(false)
    })

    test('⌘[ ] order: the list, then the homes the section draws by bot name, then the Playground', () => {
        const ids = sidebarWorkspaceOrder(workspaces, folders, true, true, homes([])).map((w) => w.id)
        expect(ids).toEqual(['home', 'pinned', 'two', 'one', 'alpha-home', 'quiet-home', 'scribe-home', 'play'])
    })

    test('a hidden bot\'s home is nowhere; the Playground off is nowhere; the others keep their place', () => {
        const ids = sidebarWorkspaceOrder(workspaces, folders, true, false, homes(['quiet'])).map((w) => w.id)
        expect(ids).toEqual(['home', 'pinned', 'two', 'one', 'alpha-home', 'scribe-home'])
        // without the section (Show Bots off, the phone, All sessions) a home is an ordinary workspace, as before
        expect(sidebarWorkspaceOrder(workspaces, folders, true, true).map((w) => w.id))
            .toEqual(['home', 'pinned', 'two', 'one', 'scribe-home', 'alpha-home', 'quiet-home', 'play'])
        // sessions follow their workspace
        expect(sessionsInSidebarOrder(workspaces, folders, true, false, homes(['alpha', 'quiet'])).map((e) => e.session.id))
            .toEqual(['home-s', 'pinned-s', 'two-s', 'one-s', 'scribe-home-s'])
    })

    test('the section\'s bots: all but the hidden, by name; hiding twice keeps one name, showing takes it out', () => {
        expect(sidebarBots(BOTS, []).map((b) => b.name)).toEqual(['alpha', 'quiet', 'scribe'])
        expect(sidebarBots(BOTS, ['scribe', 'gone']).map((b) => b.name)).toEqual(['alpha', 'quiet'])
        expect(withHiddenBot(['a'], 'b', true)).toEqual(['a', 'b'])
        expect(withHiddenBot(['a', 'b'], 'b', true)).toEqual(['a', 'b'])
        expect(withHiddenBot(['a', 'b'], 'a', false)).toEqual(['b'])
        expect(withHiddenBot([], 'a', false)).toEqual([])
    })

    test('under a bot: its own session wherever it was opened, first; then its home\'s other sessions', () => {
        const list = [
            ws('elsewhere', '/p/x', {}, [session('x1'), session('mine', { bot: 'scribe' })]),
            ws('scribe-home', '/b/scribe/', {}, [session('h1'), session('h2')]),
            ws('other', '/b/scribe-two', {}, [session('o1')])
        ]
        expect(botRowSessions(bot('scribe', '/b/scribe'), list).map((e) => e.session.id)).toEqual(['mine', 'h1', 'h2'])
        expect(botRowSessions(bot('nobody', '/b/nobody'), list)).toEqual([])
    })
})

test.describe('defaults', () => {
    test('the Playground is off unless saved on; Bots are on unless saved off', () => {
        expect(SHOW_PLAYGROUND_DEFAULT).toBe(false)
        expect(playgroundShown(undefined)).toBe(false)
        expect(playgroundShown({})).toBe(false)
        expect(playgroundShown({ showPlayground: true })).toBe(true)
        expect(playgroundShown({ showPlayground: false })).toBe(false)
        expect(SHOW_BOTS_DEFAULT).toBe(true)
        expect(botsShown({})).toBe(true)
        expect(botsShown({ showBots: false })).toBe(false)
        expect(hiddenBotNames({ hiddenBots: ['a', 3 as unknown as string, 'b'] })).toEqual(['a', 'b'])
        expect(hiddenBotNames({ hiddenBots: 'a' as unknown as string[] })).toEqual([])
        expect(hiddenBotNames(undefined)).toEqual([])
    })
})

test.describe('settings API', () => {
    test('showBots and hiddenBots are open; null clears back to the default', () => {
        expect(SETTING_RULES.showBots.access).toBe('open')
        expect(SETTING_RULES.hiddenBots.access).toBe('open')
        const off = applySettingsPatch({ showBots: true } as UserSettings, { showBots: false })
        expect(off.ok && off.next.showBots).toBe(false)
        const cleared = applySettingsPatch({ showPlayground: true } as UserSettings, { showPlayground: null })
        expect(cleared.ok).toBe(true)
        if (cleared.ok) {
            expect('showPlayground' in cleared.next).toBe(false)
            expect(playgroundShown(cleared.next)).toBe(false)
        }
    })

    test('hiddenBots: bot names only, each once, at most 64', () => {
        const ok = applySettingsPatch(undefined, { hiddenBots: ['scribe', 'scribe', 'release-notes'] })
        expect(ok.ok && ok.next.hiddenBots).toEqual(['scribe', 'release-notes'])
        for (const bad of [['Bad Name'], ['-dash'], ['none'], [3], 'scribe', ['x'.repeat(33)], Array.from({ length: 65 }, (_, i) => `b${i}`)]) {
            const result = applySettingsPatch(undefined, { hiddenBots: bad })
            expect(result.ok, JSON.stringify(bad).slice(0, 40)).toBe(false)
            if (!result.ok) expect(result).toMatchObject({ status: 400, code: 'bad_setting' })
        }
        expect(applySettingsPatch(undefined, { hiddenBots: Array.from({ length: 64 }, (_, i) => `b${i}`) }).ok).toBe(true)
        const badShow = applySettingsPatch(undefined, { showBots: 'yes' })
        expect(badShow.ok).toBe(false)
    })

    test('the Bots tab\'s header button is gone: a list read back with it still saves, without it', () => {
        const result = applySettingsPatch(undefined, { hiddenHeaderButtons: ['bots', 'loop'] })
        expect(result.ok && result.next.hiddenHeaderButtons).toEqual(['loop'])
    })
})
