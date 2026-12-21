import { test, expect } from '@playwright/test'
import type { BotView } from '../../src/shared/bots'
import { botsShown, hiddenBotNames, playgroundShown, SHOW_BOTS_DEFAULT, SHOW_PLAYGROUND_DEFAULT, type TerminalSession, type UserSettings, type Workspace } from '../../src/shared/types'
import { applySettingsPatch, SETTING_RULES } from '../../src/main/settingsApi'
import { sessionsInSidebarOrder, sidebarWorkspaceOrder, withKeptInPlace, type SidebarBotHomes } from '../../src/renderer/src/utils/sessionNavigation'
import { HIDDEN_BOTS_MAX } from '../../src/shared/bots'
import {
    botHomePaths,
    botPlaceOf,
    botOwnSession,
    botRowOfSession,
    comparablePath,
    hideBotProblem,
    inBotHome,
    isBotHomeWorkspace,
    otherHomeSessions,
    sidebarBots,
    withHiddenBot
} from '../../src/renderer/src/utils/bots'

/**
 * T612 — the sidebar's Bots section without Electron (PR 6 of the bots plan, 2026-12-18; decision 0027): which
 * workspace is a bot's home and where it goes in ⌘[ ]'s order (after the list, before the Playground, by bot name;
 * a hidden bot's home nowhere; a workspace that is no home where it was), the rows under a bot, the Playground off
 * unless turned on, and the two new settings through the API (`showBots`, `hiddenBots` — a bad name is 400).
 * Codex review (2026-12-18): a home stays out of the folders with the section off, the Home workspace is never a home,
 * a home's worktrees go with it, ⌘[ ] walks a bot row as drawn, Go to Folder's place, a drag keeps a home in place,
 * the 64 cap from the sidebar too.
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

function homes(hidden: string[], showBots = true): SidebarBotHomes {
    return { all: botHomePaths(BOTS, workspaces), shown: showBots ? sidebarBots(BOTS, hidden).map((b) => comparablePath(b.home)) : [] }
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
        // All sessions and the phone list every workspace: a home is an ordinary one there
        expect(sidebarWorkspaceOrder(workspaces, folders, true, true).map((w) => w.id))
            .toEqual(['home', 'pinned', 'two', 'one', 'scribe-home', 'alpha-home', 'quiet-home', 'play'])
        expect(sessionsInSidebarOrder(workspaces, folders, true, false).map((e) => e.session.id))
            .toEqual(['home-s', 'pinned-s', 'two-s', 'one-s', 'scribe-home-s', 'alpha-home-s', 'quiet-home-s'])
    })

    test('Show Bots off: the homes are nowhere in the folders, like the Playground off (review 1)', () => {
        const ids = sidebarWorkspaceOrder(workspaces, folders, true, false, homes([], false)).map((w) => w.id)
        expect(ids).toEqual(['home', 'pinned', 'two', 'one'])
    })

    test('the Home workspace at a bot\'s home stays Home, once, and is no bot home (review 3)', () => {
        const atHome = [ws('home', '/b/scribe', { isHome: true }), ws('one', '/p/one')]
        const set = botHomePaths(BOTS, atHome)
        expect(set.has('/b/scribe')).toBe(false)
        expect(set.has('/b/alpha')).toBe(true)
        const order = sidebarWorkspaceOrder(atHome, [], true, false, { all: set, shown: ['/b/scribe'] }).map((w) => w.id)
        expect(order).toEqual(['home', 'one'])
        // the Home workspace is no home: its sessions are no «other sessions in this home»; the bot's own is its row
        const withOwn = [ws('home', '/b/scribe', { isHome: true }, [session('h1'), session('mine', { bot: 'scribe' })])]
        expect(otherHomeSessions(bot('scribe', '/b/scribe'), withOwn)).toEqual([])
        expect(botOwnSession(bot('scribe', '/b/scribe'), withOwn)?.session.id).toBe('mine')
    })

    test('a home\'s worktrees go with it: out of the folders, under the bot, after the home (review 4)', () => {
        const list = [
            ws('one', '/p/one'),
            ws('scribe-home', '/b/scribe', {}, [session('h1')]),
            ws('wt', '/b/scribe-wt/feature', { parentWorkspaceId: 'scribe-home' }, [session('w1')]),
            ws('one-wt', '/p/one-wt', { parentWorkspaceId: 'one' }, [session('ow1')])
        ]
        const set = botHomePaths(BOTS, list)
        expect(inBotHome(list[2], list, set)).toBe(true)
        expect(inBotHome(list[3], list, set)).toBe(false)
        const shown = { all: set, shown: ['/b/scribe'] }
        expect(sidebarWorkspaceOrder(list, [], true, false, shown).map((w) => w.id)).toEqual(['one', 'one-wt', 'scribe-home', 'wt'])
        expect(sidebarWorkspaceOrder(list, [], true, false, { all: set, shown: [] }).map((w) => w.id)).toEqual(['one', 'one-wt'])
        expect(otherHomeSessions(bot('scribe', '/b/scribe'), list).map((e) => e.session.id)).toEqual(['h1', 'w1'])
        expect(otherHomeSessions(bot('scribe', '/b/scribe'), list, false).map((e) => e.session.id)).toEqual(['h1'])
    })

    test('⌘[ ] from a bot\'s session walks the Bots section: a row a step, asleep bots skipped (PR 7)', () => {
        const list = [
            ws('one', '/p/one', {}, [session('o1')]),
            ws('scribe-home', '/b/scribe', {}, [session('plain'), session('own-s', { bot: 'scribe' })]),
            ws('alpha-home', '/b/alpha', {}, [session('own-a', { bot: 'alpha' })]),
            ws('quiet-home', '/b/quiet', {}, [session('q-plain')])
        ]
        const shown = sidebarBots(BOTS, [])
        // alpha, quiet (asleep — skipped), scribe: one step each
        expect(botRowOfSession('own-a', shown, list)?.map((e) => e.session.id)).toEqual(['own-a', 'own-s'])
        expect(botRowOfSession('own-s', shown, list)?.map((e) => e.session.id)).toEqual(['own-a', 'own-s'])
        // a plain session in a home, or any other session, walks its own workspace's list
        expect(botRowOfSession('plain', shown, list)).toBeNull()
        expect(botRowOfSession('o1', shown, list)).toBeNull()
        // a bot taken off the sidebar is no step
        expect(botRowOfSession('own-s', sidebarBots(BOTS, ['scribe']), list)).toBeNull()
        expect(botRowOfSession('own-a', sidebarBots(BOTS, ['scribe']), list)?.map((e) => e.session.id)).toEqual(['own-a'])
    })

    test('Go to Folder\'s place: under the bot, nowhere when it is not drawn, else the folders (review 7)', () => {
        const list = [ws('one', '/p/one'), ws('scribe-home', '/b/scribe'), ws('wt', '/b/wt', { parentWorkspaceId: 'scribe-home' })]
        expect(botPlaceOf(list[1], list, BOTS, ['scribe'])).toEqual({ bot: 'scribe' })
        expect(botPlaceOf(list[2], list, BOTS, ['scribe'])).toEqual({ bot: 'scribe' })
        expect(botPlaceOf(list[1], list, BOTS, ['alpha'])).toBe('none')
        expect(botPlaceOf(list[0], list, BOTS, ['scribe'])).toBeNull()
    })

    test('a drag of the rows shown keeps a home where it was in the saved order (review 8)', () => {
        const a = ws('a', '/p/a'), home = ws('scribe-home', '/b/scribe'), b = ws('b', '/p/b'), c = ws('c', '/p/c')
        const kept = (w: Workspace) => w === home
        expect(withKeptInPlace([a, home, b, c], [b, a, c], kept).map((w) => w.id)).toEqual(['b', 'scribe-home', 'a', 'c'])
        expect(withKeptInPlace([home, a, b], [b, a], kept).map((w) => w.id)).toEqual(['scribe-home', 'b', 'a'])
        // a row the full list did not know of is not lost
        expect(withKeptInPlace([a, home], [c, a], kept).map((w) => w.id)).toEqual(['c', 'scribe-home', 'a'])
    })

    test('the section\'s bots: all but the hidden, by name; hiding twice keeps one name, showing takes it out', () => {
        expect(sidebarBots(BOTS, []).map((b) => b.name)).toEqual(['alpha', 'quiet', 'scribe'])
        expect(sidebarBots(BOTS, ['scribe', 'gone']).map((b) => b.name)).toEqual(['alpha', 'quiet'])
        expect(withHiddenBot(['a'], 'b', true)).toEqual(['a', 'b'])
        expect(withHiddenBot(['a', 'b'], 'b', true)).toEqual(['a', 'b'])
        expect(withHiddenBot(['a', 'b'], 'a', false)).toEqual(['b'])
        expect(withHiddenBot([], 'a', false)).toEqual([])
    })

    test('Remove from Sidebar holds the Settings API\'s cap of 64; one already off is no problem (review 9)', () => {
        const full = Array.from({ length: HIDDEN_BOTS_MAX }, (_, i) => `b${i}`)
        expect(hideBotProblem(full.slice(1), 'new')).toBeNull()
        expect(hideBotProblem(full, 'new')).toContain(`${HIDDEN_BOTS_MAX} bots`)
        expect(hideBotProblem(full, 'b3')).toBeNull()
        expect(applySettingsPatch(undefined, { hiddenBots: withHiddenBot(full.slice(1), 'new', true) }).ok).toBe(true)
    })

    test('a bot\'s row is its own session in its home; one marked elsewhere stays its workspace\'s; the home\'s others are counted apart', () => {
        const list = [
            ws('elsewhere', '/p/x', {}, [session('x1'), session('old', { bot: 'scribe' })]),
            ws('scribe-home', '/b/scribe/', {}, [session('h1'), session('h2')]),
            ws('other', '/b/scribe-two', {}, [session('o1')])
        ]
        expect(botOwnSession(bot('scribe', '/b/scribe'), list)).toBeNull()
        const withOwn = list.map((w) => (w.id === 'scribe-home' ? { ...w, sessions: [...w.sessions, session('mine', { bot: 'scribe' })] } : w))
        expect(botOwnSession(bot('scribe', '/b/scribe'), withOwn)?.session.id).toBe('mine')
        expect(botOwnSession(bot('nobody', '/b/nobody'), list)).toBeNull()
        expect(otherHomeSessions(bot('scribe', '/b/scribe'), list).map((e) => e.session.id)).toEqual(['h1', 'h2'])
        expect(otherHomeSessions(bot('nobody', '/b/nobody'), list)).toEqual([])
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
        const cleared = applySettingsPatch({ showPlayground: true, showBots: false, hiddenBots: ['scribe'] } as UserSettings, { showPlayground: null, showBots: null, hiddenBots: null })
        expect(cleared.ok).toBe(true)
        if (cleared.ok) {
            expect('showPlayground' in cleared.next).toBe(false)
            expect(playgroundShown(cleared.next)).toBe(false)
            expect('showBots' in cleared.next).toBe(false)
            expect(botsShown(cleared.next)).toBe(true)
            expect('hiddenBots' in cleared.next).toBe(false)
            expect(hiddenBotNames(cleared.next)).toEqual([])
            expect(cleared.changed).toEqual(expect.arrayContaining(['showBots', 'hiddenBots']))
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
