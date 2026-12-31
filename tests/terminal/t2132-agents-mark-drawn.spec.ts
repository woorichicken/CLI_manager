import { expect, test } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2132 — where the mark meets the state: the Mac window's store of dots, and the phone page. */

const MAC = `
import { createRoot } from 'react-dom/client'
import { judgedState, setScreenStatusOptions, useAllSessionScreenStatuses, useScreenStatusCounts, useSessionIdsInState, useSessionScreenStatus } from '@r/hooks/useSessionScreenStatus'

let tell = () => {}
Object.assign(window, { draws: {}, tell: (message) => tell(message), marking: (markUnseenDone) => setScreenStatusOptions({ markUnseenDone, statusSummary: true, summarizeBranches: true }), api: {
    onSessionScreenStatus: (callback) => { tell = callback; return () => {} },
    getSessionScreenStatuses: async () => window.first ?? new Promise(() => {}),
    getYourTurn: async () => ({}), onYourTurn: () => () => {}, takeOverYourTurn: async () => true
} })
const IDS = ['a', 'b']
function Row({ id }) {
    window.draws[id] = (window.draws[id] ?? 0) + 1
    const row = useSessionScreenStatus(id)
    return <p id={id}>{row.enabled ? row.status?.state ?? 'idle' : 'off'}</p>
}
function Rest() {
    const counts = useScreenStatusCounts(IDS)
    const done = useSessionIdsInState('done', IDS)
    const { statuses } = useAllSessionScreenStatuses()
    return <><p id="counts">{['waiting', 'error', 'done', 'working'].map((state) => counts[state]).join()}</p><p id="done">{[...done].join()}</p><p id="judged">{IDS.map((id) => judgedState(statuses.get(id))).join()}</p></>
}
createRoot(document.getElementById('root')).render(<>{IDS.map((id) => <Row key={id} id={id} />)}<Rest /></>)
`

type MacPage = Window & { draws: Record<string, number>; tell(message: object): void; marking(on: boolean): void }
const says = (over: object): object => ({ enabled: true, running: true, reset: false, changes: [], ...over })
const is = (sessionId: string, state: string) => ({ sessionId, state })

test('T2132 the Mac window draws, counts and filters by the drawn state, and keeps the judged one', async () => {
    const view: ComponentPage = await openComponentPage(MAC)
    try {
        const { page } = view
        const tell = (over: object) => page.evaluate((message) => (window as unknown as MacPage).tell(message), says(over))
        const shows = async (a: string, b: string, counts: string, judged: string): Promise<void> => {
            await expect(page.locator('#a')).toHaveText(a)
            await expect(page.locator('#b')).toHaveText(b)
            await expect(page.locator('#counts')).toHaveText(counts)
            await expect(page.locator('#judged')).toHaveText(judged)
        }
        await tell({ reset: true, changes: [is('a', 'done')] })
        await shows('done', 'idle', '0,0,1,0', 'done,idle')
        await expect(page.locator('#done')).toHaveText('a')
        await tell({ agentsRun: ['a', 'b'] })
        await shows('working', 'working', '0,0,0,2', 'done,idle')
        await expect(page.locator('#done')).toHaveText('')

        // a dot that stays draws nothing again
        const before = await page.evaluate(() => (window as unknown as MacPage).draws.a)
        await tell({ changes: [is('c', 'working')] })
        await tell({ changes: [is('c', 'idle')] })
        expect(await page.evaluate(() => (window as unknown as MacPage).draws.a)).toBe(before)

        await tell({ changes: [{ ...is('a', 'waiting'), question: 'Ship it?' }, is('b', 'error')] })
        await shows('waiting', 'error', '1,1,0,0', 'waiting,error')
        await tell({ changes: [is('a', 'working'), is('b', 'idle')] })
        await shows('working', 'working', '0,0,0,2', 'working,idle')
        await tell({ changes: [is('a', 'done')] })
        await page.evaluate(() => (window as unknown as MacPage).marking(false))
        await shows('working', 'working', '0,0,0,2', 'done,idle')
        await tell({ agentsRun: ['b'] })
        await shows('idle', 'working', '0,0,0,1', 'done,idle')
        await page.evaluate(() => (window as unknown as MacPage).marking(true))
        await tell({ agentsRun: [] })
        await shows('done', 'idle', '0,0,1,0', 'done,idle')

        // turned off, and a main that does not say it (a reset without the field)
        await tell({ agentsRun: ['a'] })
        await tell({ enabled: false, running: false, reset: true })
        await shows('off', 'off', '0,0,0,0', 'idle,idle')
        await tell({ reset: true, changes: [is('a', 'done')] })
        await shows('done', 'idle', '0,0,1,0', 'done,idle')
    } finally {
        await view.close()
    }
})

const PHONE = `
import { createRoot } from 'react-dom/client'
import { PhoneApp } from '@r/phone/PhoneApp'
import '@r/phone/phone-theme.css'
import '@r/phone/phone.css'

// a turn as long as the banner asks for is over in no time
let ahead = 0
const clock = Date.now
Date.now = () => clock() + ahead
Object.assign(window, { later: (ms) => { ahead += ms }, list: { sessions: [], sessionFolders: [] } })
window.fetch = async (url) => {
    const path = String(url)
    return new Response(JSON.stringify(path.includes('/sessions') ? window.list : path.includes('/me') ? { access: 'full', role: 'drive', via: 'device' } : { threads: [], commands: [], triggers: [], tasks: [], turns: [] }), { status: 200 })
}
createRoot(document.getElementById('root')).render(<PhoneApp />)
`

for (const width of [390, 480]) {
    test(`T2132 the phone draws and counts it at work while its banner goes by the turn, ${width} wide`, async () => {
        const view = await openComponentPage(PHONE, { appStyles: true })
        try {
            const { page } = view
            await page.setViewportSize({ width, height: 700 })
            const row = page.locator('[data-testid="phone-session-row"][data-session-id="lead"]')
            const pill = (state: string) => page.locator(`[data-status-pill="${state}"]`)
            const show = (state: string, more: object = {}): Promise<void> => page.evaluate(([s, m]) => {
                const session = { id: 'lead', name: 'Site review', workspaceId: 'w', workspaceName: 'Shop', agent: 'claude', state: s, ...m as object }
                Object.assign(window, { list: { sessions: [session, { ...session, id: 'other', name: 'Other', state: 'waiting', agentsRun: undefined }], sessionFolders: [] } })
            }, [state, more] as const)
            await show('working')
            await expect(row).toHaveAttribute('data-state', 'working', { timeout: 10_000 })
            await page.evaluate(() => (window as unknown as { later(ms: number): void }).later(10 * 60_000))
            await show('done', { agentsRun: true })
            // the turn ended: the banner says so as ever
            await expect(page.getByTestId('phone-droplet')).toContainText('Site review', { timeout: 10_000 })
            await expect(row).toHaveAttribute('data-state', 'working')
            await expect(row.locator('.phone-dot-working')).toHaveCount(1)
            await expect(pill('done')).toHaveAttribute('data-count', '0')
            await show('error', { agentsRun: true, error: 'API Error' })
            await expect(row).toHaveAttribute('data-state', 'error', { timeout: 10_000 })
            await show('done')
            await expect(row).toHaveAttribute('data-state', 'done', { timeout: 10_000 })
            await expect(pill('done')).toHaveAttribute('data-count', '1')
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
        } finally {
            await view.close()
        }
    })
}
