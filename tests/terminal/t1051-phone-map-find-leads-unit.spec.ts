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

test.describe('T1051 the lead picked by name stays marked until the map shows something else', () => {
    const LEADS = Array.from({ length: 5 }, (_, i) => `lead-${i}`)
    const dataWithout = (...gone: string[]): PhoneSessionsResponse => {
        const rows = LEADS.filter((lead) => !gone.includes(lead)).flatMap((lead) => [{ id: lead, depth: 0 }, ...Array.from({ length: 12 }, (_, i) => ({ id: `${lead}-${i}`, depth: 1 }))])
        return { sessions: rows.map(({ id }) => ({ id, name: id, state: 'idle', icon: {} })), sessionFolders: [], tree: { rows, unlinked: [] } } as unknown as PhoneSessionsResponse
    }

    test.afterEach(() => {
        for (const name of ['window', 'ResizeObserver']) delete (globalThis as Record<string, unknown>)[name]
    })

    /** Map › All with a canvas and an open list that scroll as a browser does: an event after each move, `scrollIntoView` moving both. */
    async function openAll() {
        let drawn: ComponentRunner | undefined
        let moved = false
        const canvas = {
            clientWidth: 344, clientHeight: 560, scrollLeft: 0, scrollTop: 0,
            get scrollHeight(): number {
                return Math.max(560, drawn?.all(({ props }) => props.className === 'phone-map-scale')[0]?.props.style.height ?? 0)
            },
            scrollTo({ top = 0 }: { top?: number }) {
                const next = Math.round(Math.min(Math.max(0, top), canvas.scrollHeight - canvas.clientHeight))
                moved ||= next !== canvas.scrollTop
                canvas.scrollTop = next
            }
        }
        const list = {
            offsetTop: 49, clientHeight: 144, scrollTop: 0,
            querySelector: () => {
                const at = drawn!.byTestId('phone-map-outline-row').findIndex((row) => row.props['aria-current'])
                return at < 0 ? null : { offsetTop: 49 + at * 48, offsetHeight: 48, scrollIntoView: () => canvas.scrollTo({ top: canvas.scrollTop - 196 }) }
            }
        }
        let resized = (): void => {}
        Object.assign(globalThis, {
            window: { matchMedia: () => ({ matches: false }) },
            ResizeObserver: class { constructor(heard: () => void) { resized = heard } observe(): void {} disconnect(): void {} }
        })
        const { PhoneMapPanel } = await loadComponent<{ PhoneMapPanel: (props: unknown) => unknown }>('src/renderer/src/phone/PhoneMapPanel.tsx')
        const map = (drawn = new ComponentRunner(PhoneMapPanel, { data: dataWithout(), startId: null, onClose: () => {}, onOpen: () => {} }, (props) =>
            props['data-testid'] === 'phone-map-canvas' ? canvas : props.className === 'phone-map-outline-list' ? list : null
        ))
        const act = (what: () => void): void => {
            map.act(what)
            // a map grown shorter than where it stood is clamped
            canvas.scrollTo({ top: canvas.scrollTop })
            while (moved) {
                moved = false
                map.act(() => map.byTestId('phone-map-canvas')[0].props.onScroll({ currentTarget: canvas }))
            }
        }
        const on = (event: string, given: unknown = {}): void => act(() => map.byTestId('phone-map-canvas')[0].props[event]?.(given))
        const press = (where: 'rail' | 'map'): void => on('onPointerDownCapture', { target: { closest: (selector: string) => (where === 'rail' && selector === '.phone-map-float' ? {} : null) } })
        const click = (id: string): void => act(() => map.byTestId(id)[0].props.onClick())
        const openList = (): void => {
            press('rail')
            click('phone-map-outline-rail')
        }
        const pick = (lead: string): void => {
            if (map.byTestId('phone-map-outline-rail').length > 0) openList()
            press('rail')
            act(() => map.byTestId('phone-map-outline-row').find((row) => row.props['data-session-id'] === lead)!.props.onClick())
        }
        const scroll = (top: number): void => act(() => canvas.scrollTo({ top }))
        const show = (data: PhoneSessionsResponse): void => act(() => map.update({ data }))
        const resize = (clientWidth: number, clientHeight: number): void => act(() => {
            Object.assign(canvas, { clientWidth, clientHeight })
            resized()
        })
        const marked = (): string | null => {
            const rows = map.byTestId('phone-map-outline-row')
            if (rows.length > 0) return rows.find((row) => row.props['aria-current'])?.props['data-session-id'] ?? null
            const at = map.all(({ props }) => props.className === 'phone-map-rail-mark').findIndex(({ props }) => props['data-current'])
            return LEADS.filter((lead) => map.byTestId('phone-map-node').some((pill) => pill.props['data-session-id'] === lead))[at] ?? null
        }
        /** The lead the map itself shows now. */
        const seen = (data: PhoneSessionsResponse): string | null => {
            const { rows } = data.tree as { rows: Array<{ id: string; depth: number }> }
            const zoom = Number(map.all(({ props }) => 'data-zoom' in props)[0].props['data-zoom'])
            const groups = leadGroups(rows, [], forestLayout(rows, [], canvas.clientWidth), new Map(data.sessions.map((session) => [session.id, session])))
            return leadAt(groups, viewLine(canvas.scrollTop, canvas.clientHeight, canvas.scrollHeight) / zoom)
        }
        return { canvas, list, on, press, click, openList, pick, scroll, show, resize, marked, seen }
    }

    test('a pan that starts on the rail, a wheel, one on the map and a scroll with neither move it', async () => {
        const { canvas, on, press, pick, scroll, show, marked } = await openAll()
        const end = canvas.scrollHeight
        for (const start of [() => press('rail'), () => on('onWheel'), () => press('map'), () => {}]) {
            pick(LEADS[1])
            expect(marked()).toBe(LEADS[1])
            start()
            scroll(end)
            const at = canvas.scrollTop
            show(dataWithout())
            expect(canvas.scrollTop, 'the next list does not take the map back').toBe(at)
            expect(marked()).toBe(LEADS[4])
        }
    })

    test('opening the list scrolls the list, not the map, and a zoom around the lead keeps it', async () => {
        const { canvas, list, openList, pick, click, marked } = await openAll()
        pick(LEADS[3])
        const at = canvas.scrollTop
        openList()
        expect([canvas.scrollTop, list.scrollTop]).toEqual([at, 3 * 48 - 48])
        expect(marked()).toBe(LEADS[3])
        pick(LEADS[3])
        click('phone-map-zoom-in')
        expect(canvas.scrollTop).toBeGreaterThan(at)
        expect(marked()).toBe(LEADS[3])
    })

    test('a map that changes without a scroll: the mark is where the map is', async () => {
        const { canvas, press, pick, click, show, resize, marked, seen } = await openAll()
        const all = dataWithout()
        pick(LEADS[3])
        press('rail')
        show(dataWithout())
        expect(marked(), 'the same list again').toBe(LEADS[3])

        const cases: Array<[string, PhoneSessionsResponse, () => void]> = [
            ['zoomed', all, () => { for (let i = 0; i < 4; i++) click('phone-map-zoom-in') }],
            ['sessions above it ended', dataWithout(LEADS[0]), () => show(dataWithout(LEADS[0]))],
            ['turned', all, () => resize(746, 300)]
        ]
        for (const [what, now, change] of cases) {
            resize(344, 560)
            show(all)
            pick(LEADS[3])
            press('rail')
            const top = canvas.scrollTop
            change()
            expect(canvas.scrollTop, `${what}: no scroll`).toBe(top)
            expect(seen(now), what).not.toBeNull()
            expect(marked(), what).toBe(seen(now))
        }
    })

    test('the picked lead ended: the one on screen is marked', async () => {
        const { pick, show, click, marked, seen } = await openAll()
        pick(LEADS[2])
        show(dataWithout(LEADS[2]))
        expect(marked()).not.toBeNull()
        expect(marked()).toBe(seen(dataWithout(LEADS[2])))
        click('phone-map-zoom-in')
        expect(marked()).toBe(seen(dataWithout(LEADS[2])))
    })
})

test('T1051 the rail holds a mark for every lead, closer together when there are many', async () => {
    const { PhoneMapOutline } = await loadComponent<{ PhoneMapOutline: (props: unknown) => unknown }>('src/renderer/src/phone/PhoneMapOutline.tsx')
    for (const [count, height] of [[5, 560], [30, 560], [60, 560], [30, 250]] as const) {
        const groups = Array.from({ length: count }, (_, i) => ({ id: `lead-${i}`, level: 0, under: 0, waiting: 0, top: 0, bottom: 0 }))
        const rail = new ComponentRunner(PhoneMapOutline, { groups, sessions: new Map(), current: null, open: false, width: 344, height }, () => null)
        const { maxHeight, gap } = rail.all(({ props }) => props.className === 'phone-map-rail-marks')[0].props.style
        expect(rail.all(({ props }) => props.className === 'phone-map-rail-mark')).toHaveLength(count)
        expect(16 + count + (count - 1) * gap, `${count} leads in ${height}px`).toBeLessThanOrEqual(maxHeight)
        expect(gap).toBeLessThanOrEqual(6)
        if (count === 5) expect(gap).toBe(6)
    }
})
