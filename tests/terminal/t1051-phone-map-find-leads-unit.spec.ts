import { test, expect } from '@playwright/test'
import type { PhoneSession, PhoneSessionsResponse } from '../../src/shared/phone'
import { FOREST_ROW_STEP, forestLayout } from '../../src/renderer/src/phone/phoneMap'
import { leadAt, leadGroups, viewLine } from '../../src/renderer/src/phone/mapLeads'
import { searchMapSessions } from '../../src/renderer/src/phone/mapSearch'

/**
 * T1051 — no Electron. 6af83667: which sessions the phone map's floating outline lists (the lead role, or the top of a
 * tree with sessions under it), what each answers for, and which one the person is looking at. 860d5f2c: the map's
 * search is the list's (every word, any case, id) and also matches a name stored decomposed (NFD).
 */

const session = (id: string, extra: Partial<PhoneSession> = {}): PhoneSession => ({ id, name: id, workspaceId: 'w', workspaceName: 'proj', agent: null, state: 'idle', ...extra })
const rows = [
    { id: 'chief', depth: 0 },
    { id: 'leadA', depth: 1 },
    { id: 'a1', depth: 2 },
    { id: 'a2', depth: 2 },
    { id: 'plain', depth: 1 },
    { id: 'p1', depth: 2 },
    { id: 'leadB', depth: 1 },
    { id: 'bot', depth: 0 },
    { id: 'b1', depth: 1 },
    { id: 'alone', depth: 0 }
]
const sessions = new Map(
    [
        ...rows.map(({ id }) => session(id, { ...(id.startsWith('lead') ? { workRole: 'lead' as const } : {}), ...(id === 'bot' ? { bot: { name: 'bot' } } : {}), ...(['a1', 'p1', 'leadB'].includes(id) ? { state: 'waiting' as const } : {}) })),
        session('looseLead', { workRole: 'lead' }),
        session('loose')
    ].map((one) => [one.id, one])
)
const layout = forestLayout(rows, ['loose', 'looseLead'], 344)
const groups = leadGroups(rows, ['loose', 'looseLead'], layout, sessions)
const y = (id: string) => layout.nodes.find((node) => node.id === id)!.y

test('T1051 leads: the lead role anywhere, and the top of a tree that has sessions — bots too, not a worker with its own', () => {
    expect(groups.map((group) => [group.id, group.level, group.under])).toEqual([
        ['chief', 0, 6],
        ['leadA', 1, 2],
        ['leadB', 1, 0],
        ['bot', 0, 1],
        ['looseLead', 0, 0]
    ])
})

test('T1051 leads: a waiting session counts for the nearest lead over it, a waiting lead for itself', () => {
    expect(Object.fromEntries(groups.map((group) => [group.id, group.waiting]))).toEqual({ chief: 1, leadA: 1, leadB: 1, bot: 0, looseLead: 0 })
})

test('T1051 where the person is: the innermost lead there, the nearer one between trees, none past them', () => {
    expect(leadAt(groups, y('a1'))).toBe('leadA')
    expect(leadAt(groups, y('p1'))).toBe('chief')
    expect(leadAt(groups, y('leadB'))).toBe('leadB')
    expect(leadAt(groups, y('b1'))).toBe('bot')
    expect(leadAt(groups, y('looseLead') + FOREST_ROW_STEP * 4)).toBeNull()
    expect(leadAt([], 100)).toBeNull()
})

test('T1051 the view line reaches both ends of the map and never goes back while scrolling down', () => {
    for (const [client, total] of [[500, 5000], [500, 900], [500, 1300]]) {
        const last = total - client
        expect(viewLine(0, client, total)).toBe(0)
        expect(viewLine(last, client, total)).toBe(total)
        let before = -1
        for (let top = 0; top <= last; top += 10) {
            const line = viewLine(top, client, total)
            expect(line).toBeGreaterThanOrEqual(before)
            expect(line).toBeGreaterThanOrEqual(top)
            expect(line).toBeLessThanOrEqual(top + client)
            before = line
        }
    }
    expect(viewLine(2000, 500, 5000)).toBe(2250)
    expect(viewLine(0, 500, 300)).toBe(250)
})

test('T1051 search: every word in any order and case, NFD names, ids; not a thread nor another Mac’s session', () => {
    const data = {
        sessions: [
            session('s-1', { name: 'Devin 메일 확인'.normalize('NFD') }),
            session('s-2', { name: '조사: 결제 모듈', workspaceName: 'Billing' }),
            session('a1b2c3d4-0000-4000-8000-000000000000', { name: '다른 세션' }),
            session('s-3', { name: '결제 스레드', thread: true })
        ],
        sessionFolders: [],
        templateLogos: {},
        tree: null,
        otherMacs: [{ id: 'm', name: 'MacBook', sessions: [{ ...session('o-1'), name: '결제 원격' }], list: [], tree: [] }]
    } as unknown as PhoneSessionsResponse
    const ids = (query: string) => searchMapSessions(data, query)?.map((one) => one.id) ?? null
    expect(ids('메일 devin')).toEqual(['s-1'])
    expect(ids('메일'.normalize('NFD'))).toEqual(['s-1'])
    expect(ids('billing 결제')).toEqual(['s-2'])
    expect(ids('결제')).toEqual(['s-2'])
    expect(ids('a1b2c3')).toEqual(['a1b2c3d4-0000-4000-8000-000000000000'])
    expect(ids('메일 결제')).toEqual([])
    expect(ids('  ')).toBeNull()
})
