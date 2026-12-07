import { test, expect } from '@playwright/test'
import * as chatLib from '../../src/renderer/src/components/ChatView/chatLib'
import type { ConversationTurn } from '../../src/shared/conversation'

/**
 * T388 — fb-1206 7eb79e75 «화면이 렌더링 안 되는 듯» (Agents hidden left a chat blank), unit (no Electron).
 *
 * `turnsFilteredOut(turns, filters)`: null while a turn is drawn or there are none (the old «No conversation yet» stays);
 * when every turn is hidden: how many the filters hide (and of them, «Mine»), the filters on that hide any, and whether
 * turning off every chip (Mine, Agents) brings a turn back — not while the Settings choice still hides the same turns.
 * Stop's prompts are not counted and never offered.
 * `turnShown` is the rule the chat draws with. On origin/main neither function exists.
 */

const api = chatLib as unknown as Record<string, unknown>

type Filters = { onlyMine: boolean; hideAgents: boolean; hideBySettings: boolean; hiddenTurns?: ReadonlySet<number>; apiReplies?: ReadonlySet<number> }
type Result = { hidden: number; hiddenByMine: number; on: string[]; chipsReveal: boolean } | null

const user = (text: string, via?: string): ConversationTurn => ({ role: 'user', ts: null, parts: [{ kind: 'text', text }], ...(via ? { via: { kind: 'api', from: via } } : {}) }) as ConversationTurn
const answer = (text: string): ConversationTurn => ({ role: 'assistant', ts: null, parts: [{ kind: 'text', text }] }) as ConversationTurn

const NONE: Filters = { onlyMine: false, hideAgents: false, hideBySettings: false }

function judge(turns: ConversationTurn[], filters: Partial<Filters>): Result {
    expect(typeof api.turnsFilteredOut).toBe('function')
    const all = { ...NONE, ...filters }
    const withReplies = { ...all, apiReplies: all.apiReplies ?? chatLib.apiReplyTurns(turns) }
    return (api.turnsFilteredOut as (t: ConversationTurn[], f: Filters) => Result)(turns, withReplies)
}

function shownCount(turns: ConversationTurn[], filters: Partial<Filters>): number {
    expect(typeof api.turnShown).toBe('function')
    const all = { ...NONE, ...filters, apiReplies: chatLib.apiReplyTurns(turns) }
    return turns.filter((turn, index) => (api.turnShown as (t: ConversationTurn, i: number, f: Filters) => boolean)(turn, index, all)).length
}

/** only what a lead session typed through the Control API, and the answers — what the report's chat held */
const onlyFromLead = [user('[Lead] status please', 'lead'), answer('Echo: [Lead] status please'), user('[Lead] and the tests?', 'lead'), answer('All green.')]
/** the person's own message, then a lead's */
const mixed = [user('hello'), answer('Hi.'), user('[Lead] status please', 'lead'), answer('Echo')]
/** answers with no person's message before them (a notice, a resumed answer) */
const answersOnly = [answer('Resumed.'), answer('Still here.')]

test.describe('T388 a chat whose filters hide every turn', () => {
    test('a turn drawn, or none at all: no notice (the old «No conversation yet» stays)', () => {
        expect(judge([], { hideAgents: true, onlyMine: true, hideBySettings: true })).toBeNull()
        expect(judge(onlyFromLead, {})).toBeNull()
        expect(judge(mixed, { hideAgents: true })).toBeNull()
        expect(judge(mixed, { hideBySettings: true })).toBeNull()
        expect(judge(mixed, { onlyMine: true })).toBeNull()
        expect(shownCount(mixed, { hideAgents: true })).toBe(2)
        expect(shownCount(mixed, { onlyMine: true })).toBe(1)
    })

    test('«Agents hidden»: every turn came from another session → those turns, and Show turns Agents off', () => {
        expect(judge(onlyFromLead, { hideAgents: true })).toEqual({ hidden: 4, hiddenByMine: 0, on: ['agents'], chipsReveal: true })
        expect(shownCount(onlyFromLead, { hideAgents: true })).toBe(0)
    })

    test('Settings «Messages from other sessions: Hide» → the same turns; no chip to press', () => {
        expect(judge(onlyFromLead, { hideBySettings: true })).toEqual({ hidden: 4, hiddenByMine: 0, on: ['settings'], chipsReveal: false })
    })

    test('«Mine» with nothing of the person\'s → the turns Mine hides, Show all', () => {
        expect(judge(answersOnly, { onlyMine: true })).toEqual({ hidden: 2, hiddenByMine: 2, on: ['mine'], chipsReveal: true })
        expect(judge([answer('Hi.')], { onlyMine: true })).toEqual({ hidden: 1, hiddenByMine: 1, on: ['mine'], chipsReveal: true })
    })

    test('Mine and Agents both hide: Show all turns both off, so nothing stays hidden by either (review 1)', () => {
        // a plain answer and the lead's turns: Mine alone would bring back one answer and leave the lead's four out
        const withAnswer = [answer('Resumed.'), ...onlyFromLead]
        expect(judge(withAnswer, { onlyMine: true, hideAgents: true })).toEqual({ hidden: 5, hiddenByMine: 5, on: ['mine', 'agents'], chipsReveal: true })
        expect(shownCount(withAnswer, { hideAgents: true })).toBe(1)
        expect(shownCount(withAnswer, {})).toBe(5)
        expect(judge(onlyFromLead, { onlyMine: true, hideAgents: true })).toEqual({ hidden: 4, hiddenByMine: 4, on: ['mine', 'agents'], chipsReveal: true })
    })

    test('a filter on that hides none of them is not named', () => {
        // Agents on, but nothing here came from another session: Mine alone hides the answers
        expect(judge(answersOnly, { onlyMine: true, hideAgents: true })).toEqual({ hidden: 2, hiddenByMine: 2, on: ['mine'], chipsReveal: true })
    })

    test('the Settings choice blocks: Agents off would show nothing, so no Show (review 2)', () => {
        expect(judge(onlyFromLead, { hideAgents: true, hideBySettings: true })).toEqual({ hidden: 4, hiddenByMine: 0, on: ['agents', 'settings'], chipsReveal: false })
        expect(judge(onlyFromLead, { onlyMine: true, hideBySettings: true })).toEqual({ hidden: 4, hiddenByMine: 4, on: ['mine', 'settings'], chipsReveal: false })
        expect(judge(onlyFromLead, { onlyMine: true, hideAgents: true, hideBySettings: true })).toEqual({ hidden: 4, hiddenByMine: 4, on: ['mine', 'agents', 'settings'], chipsReveal: false })
        // ...but where the chips alone bring a turn back (a plain answer), Show all stays
        const withAnswer = [answer('Resumed.'), ...onlyFromLead]
        expect(judge(withAnswer, { onlyMine: true, hideBySettings: true })).toEqual({ hidden: 5, hiddenByMine: 5, on: ['mine', 'settings'], chipsReveal: true })
    })

    test('the count is of the turns read now, and leaves Stop\'s prompts out', () => {
        const turns = [user('wait'), ...onlyFromLead.slice(0, 2)]
        expect(judge(turns, { hideAgents: true, hiddenTurns: new Set([0]) })).toEqual({ hidden: 2, hiddenByMine: 0, on: ['agents'], chipsReveal: true })
        expect(judge([user('wait')], { hiddenTurns: new Set([0]) })).toBeNull()
        expect(judge([user('wait')], { hideAgents: true, hiddenTurns: new Set([0]) })).toBeNull()
    })
})
