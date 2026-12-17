import { test, expect } from '@playwright/test'
import type { Checklist, ChecklistItem } from '../../src/shared/types'
import type { BotView } from '../../src/shared/bots'
import {
    botItems,
    botNameProblem,
    botSessionId,
    botState,
    firstLine,
    foldNeedsYou,
    NEEDS_YOU_CAP,
    needsYouRows,
    openItemCount,
    sameBots,
    upNext,
    UP_NEXT_ROWS,
    wakePromptProblem
} from '../../src/renderer/src/utils/bots'

/**
 * T580 — the Bots tab's judgements without Electron (`utils/bots.ts`): which items are a bot's and their numbers,
 * the Needs you order and its fold at five, Up next (working, then planned, in checklist order), open counts,
 * a bot's state, and the empty and invalid inputs. Fails on the code before the tab: the module does not exist.
 */

let clock = 1_000
function item(text: string, extra: Partial<ChecklistItem> = {}): ChecklistItem {
    clock += 1
    return { id: `i-${text}`, text, createdAt: clock, ...extra }
}
const bot = (name: string) => ({ kind: 'bot' as const, name })
const ask = (text: string, at: number, replies: string[] = []) => ({ status: 'needs_you' as const, ask: { text, replies, at } })

function list(id: string, title: string, items: ChecklistItem[]): Checklist {
    return { id, title, items, createdAt: 1, updatedAt: 1, client: 'app' }
}

const lists: Checklist[] = [
    list('c1', 'Release', [
        item('notes', { assignee: bot('scribe'), status: 'working' }),
        item('mine', { assignee: { kind: 'session', id: 's1' }, ...ask('session question', 1) }),
        item('venue', { assignee: bot('scribe'), ...ask('\n  Which venue?\nsecond line', 300, ['A', 'B']) }),
        item('plan-a', { assignee: bot('scribe') }),
        item('done', { assignee: bot('scribe'), doneAt: 5 }),
        item('canceled', { assignee: bot('scribe'), status: 'canceled' })
    ]),
    list('c2', 'Ops', [
        item('wait', { assignee: bot('scribe'), status: 'waiting', wait: 'CI' }),
        item('plan-b', { assignee: bot('scribe') }),
        item('triage-q', { assignee: bot('triage'), ...ask('Close it?', 100, ['Yes']) }),
        item('plan-c', { assignee: bot('scribe') }),
        item('work-2', { assignee: bot('scribe'), status: 'working' }),
        item('plain')
    ])
]

test.describe('items', () => {
    test('only bot items, with their checklist and 1-based number', () => {
        const rows = botItems(lists)
        expect(rows.map((row) => row.text)).toEqual(['notes', 'venue', 'plan-a', 'done', 'canceled', 'wait', 'plan-b', 'triage-q', 'plan-c', 'work-2'])
        const venue = rows.find((row) => row.text === 'venue')!
        expect(venue).toMatchObject({ checklistId: 'c1', checklistTitle: 'Release', n: 3, bot: 'scribe', state: 'needs_you', key: 'c1:i-venue' })
        expect(rows.find((row) => row.text === 'done')!.state).toBe('done')
        expect(botItems([])).toEqual([])
    })

    test('open is the API\'s count (OPEN_ITEM_STATES): working, waiting, planned and needs_you — not done or canceled', () => {
        const rows = botItems(lists)
        expect(openItemCount(rows, 'scribe')).toBe(7)
        expect(openItemCount(rows, 'triage')).toBe(1)
        expect(openItemCount(rows, 'nobody')).toBe(0)
    })

    test('Up next: working first, then planned, each in checklist order, three rows', () => {
        const rows = botItems(lists)
        expect(UP_NEXT_ROWS).toBe(3)
        expect(upNext(rows, 'scribe').map((row) => row.text)).toEqual(['notes', 'work-2', 'plan-a'])
        expect(upNext(rows, 'scribe', 10).map((row) => row.text)).toEqual(['notes', 'work-2', 'plan-a', 'plan-b', 'plan-c'])
        expect(upNext(rows, 'triage')).toEqual([])
    })
})

test.describe('Needs you', () => {
    test('bots only, oldest question first; the first non-empty line and the replies', () => {
        const rows = needsYouRows(lists)
        expect(rows.map((row) => row.text)).toEqual(['triage-q', 'venue'])
        expect(rows[1]).toMatchObject({ question: 'Which venue?', replies: ['A', 'B'], askedAt: 300, n: 3 })
        expect(firstLine('\n\n  x  \ny')).toBe('x')
        expect(firstLine('')).toBe('')
    })

    test('the same ask time keeps header order', () => {
        const same = [list('a', 'A', [item('one', { assignee: bot('x'), ...ask('q', 7) })]), list('b', 'B', [item('two', { assignee: bot('y'), ...ask('q', 7) })])]
        expect(needsYouRows(same).map((row) => row.text)).toEqual(['one', 'two'])
    })

    test('five rows, then «Show N more»; a fold never hides exactly one row; expanded shows all', () => {
        expect(NEEDS_YOU_CAP).toBe(5)
        const rows = (n: number) => Array.from({ length: n }, (_, i) => i)
        expect(foldNeedsYou(rows(0), false)).toEqual({ visible: [], hidden: 0 })
        expect(foldNeedsYou(rows(5), false)).toEqual({ visible: rows(5), hidden: 0 })
        expect(foldNeedsYou(rows(6), false)).toEqual({ visible: rows(6), hidden: 0 })
        expect(foldNeedsYou(rows(7), false)).toEqual({ visible: rows(5), hidden: 2 })
        expect(foldNeedsYou(rows(12), false).hidden).toBe(7)
        expect(foldNeedsYou(rows(12), true)).toEqual({ visible: rows(12), hidden: 0 })
    })
})

test.describe('a bot', () => {
    test('its session is the one marked with its name; asleep without one', () => {
        const sessions = [{ id: 's1' }, { id: 's2', bot: 'scribe' }, { id: 's3', bot: 'other' }]
        expect(botSessionId('scribe', sessions)).toBe('s2')
        expect(botSessionId('triage', sessions)).toBeNull()
        expect(botState(null, () => 'working')).toBe('asleep')
        expect(botState('s2', (id) => (id === 's2' ? 'waiting' : undefined))).toBe('waiting')
        expect(botState('s2', () => undefined)).toBe('idle')
    })

    test('a refresh with the same bots is the same list', () => {
        const a: BotView[] = [{ name: 'x', home: '/b/x', sessionId: null, openItems: 1, needsYou: 0, memory: null }]
        expect(sameBots(a, [{ ...a[0], openItems: 9 }])).toBe(true)
        const memory = { lines: 4, tidiedAt: null, canUndo: false, changedSinceTidy: false, lastRefusal: null }
        expect(sameBots(a, [{ ...a[0], memory }])).toBe(false)
        expect(sameBots([{ ...a[0], memory }], [{ ...a[0], memory: { ...memory, tidiedAt: 5, canUndo: true } }])).toBe(false)
        expect(sameBots(a, [{ ...a[0], sessionId: 's' }])).toBe(false)
        expect(sameBots(a, [])).toBe(false)
        expect(sameBots([], [])).toBe(true)
    })

    test('a wake needs one non-empty line; a new name follows the folder rule and is free', () => {
        expect(wakePromptProblem('')).not.toBeNull()
        expect(wakePromptProblem('   ')).not.toBeNull()
        expect(wakePromptProblem('a\nb')).not.toBeNull()
        expect(wakePromptProblem('look at the queue')).toBeNull()
        expect(botNameProblem('', [])).not.toBeNull()
        expect(botNameProblem('Bad Name', [])).not.toBeNull()
        expect(botNameProblem('-dash', [])).not.toBeNull()
        expect(botNameProblem('x'.repeat(33), [])).not.toBeNull()
        expect(botNameProblem('scribe', ['scribe'])).toMatch(/already exists/)
        expect(botNameProblem('release-notes', ['scribe'])).toBeNull()
    })
})
