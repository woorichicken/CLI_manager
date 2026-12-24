import { test, expect } from '@playwright/test'
import type { PhoneSession, PhoneSessionsResponse } from '../../src/shared/phone'
import { FOREST_ROW_STEP, forestLayout } from '../../src/renderer/src/phone/phoneMap'
import { leadAt, leadGroups, viewLine } from '../../src/renderer/src/phone/mapLeads'
import { searchMapSessions } from '../../src/renderer/src/phone/mapSearch'
import { ComponentRunner, loadComponent } from './fixtures/component-runner'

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

test.describe('T1051 the lead picked by name stays marked until the person moves the map', () => {
    const LEADS = Array.from({ length: 5 }, (_, i) => `lead-${i}`)
    const rows = LEADS.flatMap((lead) => [{ id: lead, depth: 0 }, ...Array.from({ length: 12 }, (_, i) => ({ id: `${lead}-${i}`, depth: 1 }))])
    const sessions = rows.map(({ id }) => ({ id, name: id, state: 'idle', icon: {} }))
    const data = { sessions, sessionFolders: [], tree: { rows, unlinked: [] } } as unknown as PhoneSessionsResponse

    test.afterEach(() => {
        for (const name of ['window', 'ResizeObserver']) delete (globalThis as Record<string, unknown>)[name]
    })

    async function openAll() {
        let map: ComponentRunner | undefined
        const canvas = {
            clientWidth: 344, clientHeight: 560, scrollLeft: 0, scrollTop: 0,
            get scrollHeight(): number {
                return Math.max(560, map?.all((drawn) => drawn.props.className === 'phone-map-scale')[0]?.props.style.height ?? 0)
            },
            scrollTo({ left = 0, top = 0 }: { left?: number; top?: number }) {
                Object.assign(canvas, { scrollLeft: Math.max(0, left), scrollTop: Math.min(Math.max(0, top), Math.max(0, canvas.scrollHeight - canvas.clientHeight)) })
            }
        }
        Object.assign(globalThis, { window: { matchMedia: () => ({ matches: false }) }, ResizeObserver: class { observe(): void {} disconnect(): void {} } })
        const { PhoneMapPanel } = await loadComponent<{ PhoneMapPanel: (props: unknown) => unknown }>('src/renderer/src/phone/PhoneMapPanel.tsx')
        const drawn = (map = new ComponentRunner(PhoneMapPanel, { data, startId: null, onClose: () => {}, onOpen: () => {} }, (props) => (props['data-testid'] === 'phone-map-canvas' ? canvas : null)))
        const on = (event: string, given: unknown = {}): void => drawn.act(() => drawn.byTestId('phone-map-canvas')[0].props[event]?.(given))
        const press = (where: 'rail' | 'map'): void => on('onPointerDownCapture', { target: { closest: (selector: string) => (where === 'rail' && selector === '.phone-map-float' ? {} : null) } })
        const scroll = (top?: number): void => {
            if (top !== undefined) canvas.scrollTo({ top })
            on('onScroll', { currentTarget: canvas })
        }
        const pick = (lead: string): void => {
            press('rail')
            drawn.act(() => drawn.byTestId('phone-map-outline-rail')[0].props.onClick())
            press('rail')
            drawn.act(() => drawn.byTestId('phone-map-outline-row').find((row) => row.props['data-session-id'] === lead)!.props.onClick())
            scroll()
        }
        const marked = (): number => drawn.all(({ props }) => props.className === 'phone-map-rail-mark').findIndex((mark) => mark.props['data-current'])
        return { map: drawn, canvas, on, press, scroll, pick, marked }
    }

    test('the jump and a touch leave it; a pan that starts on the rail, a wheel and one on the map do not', async () => {
        const { map, canvas, on, press, scroll, pick, marked } = await openAll()
        pick(LEADS[0])
        expect(marked()).toBe(0)
        press('rail')
        expect(marked(), 'touched, not moved').toBe(0)
        const end = canvas.scrollHeight
        scroll(end)
        expect(marked(), 'a pan from the rail').toBe(4)
        for (const start of [() => on('onWheel'), () => press('map')]) {
            pick(LEADS[1])
            expect(marked()).toBe(1)
            start()
            scroll(end)
            expect(marked()).toBe(4)
        }
        pick(LEADS[3])
        const top = canvas.scrollTop
        map.act(() => map.byTestId('phone-map-zoom-in')[0].props.onClick())
        expect(marked(), 'zoomed around the lead it jumped to').toBe(3)
        expect(canvas.scrollTop).toBeGreaterThan(top)
    })

    test('zoomed after the leads were opened and closed again, the mark is where the map is', async () => {
        const { map, canvas, press, pick, marked } = await openAll()
        pick(LEADS[4])
        press('rail')
        for (let i = 0; i < 4; i++) map.act(() => map.byTestId('phone-map-zoom-in')[0].props.onClick())
        const zoom = Number(map.all((drawn) => 'data-zoom' in drawn.props)[0].props['data-zoom'])
        const layout = forestLayout(rows, [], canvas.clientWidth)
        const groups = leadGroups(rows, [], layout, new Map(sessions.map((session) => [session.id, session as unknown as PhoneSession])))
        const seen = LEADS.indexOf(leadAt(groups, viewLine(canvas.scrollTop, canvas.clientHeight, canvas.scrollHeight) / zoom)!)
        expect(seen, 'the map shows another lead by now').not.toBe(4)
        expect(marked()).toBe(seen)
    })
})
