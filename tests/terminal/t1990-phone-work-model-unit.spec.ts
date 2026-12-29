import { test, expect } from '@playwright/test'
import { countWords, phoneWorkModel, workTreeLines } from '../../src/renderer/src/phone/phoneWork'
import type { PhoneBot, PhoneSession, PhoneSessionState, PhoneSessionsResponse } from '../../src/shared/phone'
import type { PhoneWork } from '../../src/shared/phoneWork'
import type { WorkView } from '../../src/renderer/src/utils/workViews'

const session = (id: string, state: PhoneSessionState = 'idle', more: Partial<PhoneSession> = {}): PhoneSession => ({ id, name: id, workspaceId: 'w', workspaceName: 'Shop', agent: 'claude', state, ...more })
const bot = (name: string, sessionId: string | null, more: Partial<PhoneBot> = {}): PhoneBot => ({ name, sessionId, needsYou: 0, todo: 0, ...more })
const WORK: PhoneWork = { turns: [], finished: [], checking: 0, otherBots: [] }

/** bot → lead → worker, helper · chief (lead) → coder · alone · asks */
const list = (more: Partial<PhoneSessionsResponse> = {}): PhoneSessionsResponse => ({
    worksHere: true, work: WORK, sessionFolders: [],
    sessions: [
        session('bot', 'idle', { bot: { name: 'guide' } }), session('lead', 'idle', { workRole: 'lead' }), session('worker', 'waiting', { workRole: 'work', question: 'Ship?' }), session('helper', 'working', { workRole: 'work' }),
        session('chief', 'idle', { workRole: 'lead' }), session('coder', 'error', { workRole: 'work' }), session('alone'), session('asks', 'waiting', { tags: ['docs'] }), session('thread', 'waiting', { thread: true })
    ],
    tree: { rows: [['bot', 0], ['lead', 1], ['worker', 2], ['helper', 2], ['chief', 0], ['coder', 1]].map(([id, depth]) => ({ id: String(id), depth: Number(depth) })), unlinked: ['alone', 'asks'] },
    bots: [bot('sleepy', null, { needsYou: 1, todo: 2 }), bot('guide', 'bot')],
    ...more
})
const model = (view: WorkView, scope: string | null = null, query = '', more: Partial<PhoneSessionsResponse> = {}) => phoneWorkModel(list(more), { view, scope, query })
const ids = (sessions: readonly { id: string }[] | null): string[] | undefined => sessions?.map((one) => one.id)
const asked = (one: ReturnType<typeof model>): string[] => one.questions.map((question) => question.key)

test('T1990 Bots first, with the number of what waits outside them; Everything has the leads and the rest', () => {
    const bots = model('list')
    expect(bots).toMatchObject({ hasBots: true, scope: 'bots', outside: 1, leads: [], loose: [] })
    expect(asked(bots)).toEqual(['items:sleepy'])
    const all = model('list', 'all')
    expect(asked(all)).toEqual(['items:sleepy', 'screen:worker', 'screen:asks'])
    expect(all.questions[1]).toMatchObject({ by: 'lead' })
    expect(ids(all.leads)).toEqual(['chief'])
    expect(ids(all.loose)).toEqual(['asks', 'alone'])
    expect(countWords(all.below('bot'), 'below', all.sessions)).toBe('3 below · 1 waiting · 1 working')
    expect(model('list', null, '', { bots: undefined })).toMatchObject({ hasBots: false, scope: 'all' })
})

test('T1990 Tree keeps the workers in one line until asked, but not one that waits; a fold hides what is under it', () => {
    const { forest } = model('tree')
    const shape = (folds: string[], waiting = ['worker']) => workTreeLines(forest, new Set(waiting), new Set(folds), false).map((line) => `${line.depth}:${line.kind === 'row' ? line.row.id : line.key}`)
    expect(shape([])).toEqual(['0:bot', '1:lead', '2:worker', '2:work:session:lead', '0:bot:sleepy'])
    expect(shape(['work:session:lead'])).toEqual(['0:bot', '1:lead', '2:worker', '2:helper', '2:work:session:lead', '0:bot:sleepy'])
    expect(shape(['session:lead'])).toEqual(['0:bot', '1:lead', '0:bot:sleepy'])
    expect(shape(['bot:guide'])).toEqual(['0:bot', '0:bot:sleepy'])
})

test('T1990 Everything puts the pinned sessions first and out of the tree, never a bot', () => {
    const sessions = list().sessions.map((one) => (['coder', 'bot'].includes(one.id) ? { ...one, pinned: true } : one))
    const { pinned, forest } = model('teams', 'all', '', { sessions })
    expect(ids(pinned)).toEqual(['coder'])
    expect(JSON.stringify(forest)).not.toContain('"coder"')
    expect(ids(model('teams', null, '', { sessions }).pinned)).toEqual([])
})

test('T1990 find: every word, by name, lead or tag, a name before a lead; under a bot too', () => {
    expect(ids(model('list', 'all', 'lead').found)).toEqual(['lead', 'worker', 'helper'])
    expect(ids(model('list', 'all', '#docs').found)).toEqual(['asks'])
    expect(ids(model('list', null, 'work').found)).toEqual(['worker'])
    expect(model('list', null, 'SLEEP').asleep.map((one) => one.name)).toEqual(['sleepy'])
    const tree = model('tree', 'all', 'coder')
    expect(tree.forest.map((row) => [row.id, row.match, row.children.map((child) => child.id)])).toEqual([['chief', false, ['coder']]])
    expect(asked(tree)).toEqual([])
    expect(model('tree', 'all', 'nobody')).toMatchObject({ forest: [], loose: [] })
})

test('T1990 an older Mac: its list alone fills every view', () => {
    const old: PhoneSessionsResponse = { sessionFolders: [], sessions: [session('a', 'done'), session('b', 'error', { error: 'API Error: 500' }), session('c', 'waiting'), session('d')] }
    for (const view of ['list', 'tree', 'teams'] as const) {
        const shown = phoneWorkModel(old, { view, scope: 'bots', query: '' })
        expect(shown).toMatchObject({ isOlderMac: true, checking: 0, isEmpty: false, scope: 'all' })
        expect(shown.turns.map((turn) => [turn.kind, turn.sessionId])).toEqual([['finished', 'a'], ['error', 'b']])
        expect(asked(shown)).toEqual(['screen:c'])
        expect(ids(shown.loose)).toEqual(['c', 'b', 'a', 'd'])
    }
    expect(phoneWorkModel({ ...list(), work: undefined }, { view: 'list', scope: 'all', query: '' })).toMatchObject({ isOlderMac: false, checking: null, turns: [] })
})

test('T1990 with Show Session Tree off the Mac sends the tree here; a row it hides hands its own up', () => {
    const { tree } = list()
    expect(ids(model('list', 'all', '', { tree: undefined, work: { ...WORK, tree } }).leads)).toEqual(['chief'])
    const without = list().sessions.filter((one) => one.id !== 'lead')
    expect(model('tree', null, '', { sessions: without }).below('bot')).toEqual(['worker', 'helper'])
})

test("T1990 another Mac's bot counts as one unless it was taken off the sidebar", () => {
    const sessions = [...list().sessions, session('far', 'waiting', { bot: { name: 'scout' }, host: 'Studio', hostOwned: true })]
    expect(asked(model('list', null, '', { sessions, work: { ...WORK, otherBots: ['far'] } }))).toEqual(['screen:far', 'items:sleepy'])
    expect(model('list', null, '', { sessions })).toMatchObject({ outside: 2 })
})
