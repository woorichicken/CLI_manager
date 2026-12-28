import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1354 — A notice being written, or changed, or what is written under its Release…, is still there after the person looked at a session and came back to the
 * Notices tab. A tab behind with nothing written reads nothing. How long a changed notice lasts is sent only when it was
 * chosen in the form, however late it is saved. The Macs chosen for a new one stay chosen when none is listed any more.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { NoticesPage } from '@r/components/Notices/NoticesPage'

// the page's day, moved on by the tests
const RealDate = Date
let noon = new RealDate(2026, 11, 25, 12).getTime()
globalThis.Date = class extends RealDate {
    constructor(...given: unknown[]) { super(...((given.length ? given : [noon]) as [number])) }
    static now(): number { return noon }
} as DateConstructor
let notice = { id: 'n1', text: 'Use the work account', status: 'active', target: { all: true }, targetLabel: 'All sessions', until: null as string | null, createdAt: 1, client: 'app', sessions: [], macs: [] }
let more: unknown[] = []
let macs: unknown[] = []
let reads = 0
const posted: unknown[] = []
const saved: unknown[] = []
const released: unknown[] = []
let changed = () => {}
Object.assign(window, {
    reads: () => reads, posted, saved, released,
    day: (day: number) => { noon = new RealDate(2026, 11, day, 12).getTime() },
    lasts: (until: string | null) => { notice = { ...notice, until }; changed() }, becomes: (now: object, others = more) => { notice = { ...notice, ...now }; more = others; changed() },
    listMacs: (now: unknown[]) => { macs = now },
    api: {
        getNotices: async () => { reads++; return [notice, ...more] }, onNoticesChanged: (listener: () => void) => { changed = listener; return () => { changed = () => {} } }, getNoticeMacs: async () => macs, getMacGroup: async () => ({ macs: null }),
        getSessionFolders: async () => [], onSessionFolders: () => () => {}, createNotice: async (draft: unknown) => { posted.push(draft); return { ok: true } },
        releaseNotice: async (id: string, sessions: string[], text?: string) => { released.push([id, sessions, text]); notice = { ...notice, status: 'released' }; changed(); return { ok: true } },
        updateNotice: async (_id: string, changes: unknown) => { saved.push(changes); return { ok: true } }
    }
})
function Page() {
    const [active, setActive] = useState(true)
    const [workspaces, setWorkspaces] = useState([{ id: 'w', name: 'Work', path: '/tmp', sessions: [], createdAt: 1 }])
    Object.assign(window, { front: setActive, change: () => setWorkspaces((now) => [...now]) })
    return <NoticesPage active={active} workspaces={workspaces} onShowSession={() => {}} onBack={() => {}} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Probe = { front: (on: boolean) => void; change: () => void; reads: () => number; posted: Array<{ text: string; until: string | null }>; saved: unknown[]; released: unknown[]; becomes: (now: object, others?: object[]) => void; day: (day: number) => void; lasts: (until: string | null) => void; listMacs: (now: { id: string; name: string }[]) => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.locator('[data-notice="n1"]')).toBeVisible()
})
test.afterAll(async () => view.close())

const front = async (on: boolean): Promise<void> => {
    await view.page.evaluate((value) => (window as unknown as Probe).front(value), on)
    await expect(view.page.locator('[data-notices-page]')).toHaveAttribute('aria-hidden', String(!on))
}
const reads = (): Promise<number> => view.page.evaluate(() => (window as unknown as Probe).reads())

test('a new notice half written is kept while another tab is in front', async () => {
    await view.page.locator('[data-notice-new]').click()
    await view.page.locator('[data-notice-text]').fill('The build Mac is off until Friday')
    await view.page.locator('[data-notice-length="released"]').click()
    await front(false)
    await front(true)
    await expect(view.page.locator('[data-notice-text]')).toHaveValue('The build Mac is off until Friday')
    await expect(view.page.locator('[data-notice-length="released"]')).toHaveAttribute('aria-checked', 'true')
    await view.page.locator('[data-notice-post]').click()
    await expect.poll(() => view.page.evaluate(() => (window as unknown as Probe).posted)).toEqual([{ text: 'The build Mac is off until Friday', target: { all: true }, until: null, requestReply: false }])
    await expect(view.page.locator('[data-notice-form]')).toHaveCount(0)
})

test('a change of a notice half made is kept too', async () => {
    await view.page.locator('[data-notice-edit]').click()
    await view.page.locator('[data-notice-text]').fill('Use the personal account')
    await front(false)
    await front(true)
    await expect(view.page.locator('[data-notice-text]')).toHaveValue('Use the personal account')
})

test('a cancelled notice is gone, and a tab behind reads nothing', async () => {
    await view.page.locator('[data-notice-new]').click()
    await view.page.locator('[data-notice-text]').fill('Never mind')
    await view.page.getByRole('button', { name: 'Cancel' }).click()
    await front(false)
    const before = await reads()
    await view.page.evaluate(() => (window as unknown as Probe).change())
    await view.page.waitForTimeout(300)
    expect(await reads()).toBe(before)
    await front(true)
    await expect(view.page.locator('[data-notice="n1"]')).toBeVisible()
    await expect(view.page.locator('[data-notice-form]')).toHaveCount(0)
})

test('behind with a notice half written it reads nothing either', async () => {
    await view.page.locator('[data-notice-new]').click()
    await view.page.locator('[data-notice-text]').fill('Half')
    await front(false)
    const before = await reads()
    await view.page.evaluate(() => (window as unknown as Probe).change())
    await view.page.waitForTimeout(300)
    expect(await reads()).toBe(before)
})

const WORDS = 'Use the personal account'
const lasts = (until: string | null): Promise<void> => view.page.evaluate((value) => (window as unknown as Probe).lasts(value), until)
const day = (value: number): Promise<void> => view.page.evaluate((given) => (window as unknown as Probe).day(given), value)
/** The notice's words changed on December 25, the tab left, and back on the 26th. */
async function wordsChangedYesterday(until: string | null): Promise<void> {
    await lasts(until)
    await view.page.locator('[data-notice-edit]').click()
    await view.page.locator('[data-notice-text]').fill(WORDS)
    await front(false)
    await day(26)
    await front(true)
}
const choose = (length: 'today' | 'days' | 'released'): Promise<void> => view.page.locator(`[data-notice-length="${length}"]`).click()
async function expectSaved(changes: object): Promise<void> {
    await view.page.locator('[data-notice-post]').click()
    await expect(view.page.locator('[data-notice-form]')).toHaveCount(0)
    expect(await view.page.evaluate(() => (window as unknown as Probe).saved)).toEqual([changes])
}

test('only the words changed, saved the day after: the notice ends on the day it did', async () => {
    await wordsChangedYesterday('2026-12-27')
    await expect(view.page.locator('[data-notice-preview]')).toHaveText('[Notice · until 12-27]')
    await expect(view.page.locator('[data-notice-days]')).toHaveValue('2')
    await expectSaved({ text: WORDS })
})

test('only the words changed of a notice without an end: it has none still', async () => {
    await wordsChangedYesterday(null)
    await expectSaved({ text: WORDS })
})

for (const { title, pick, until } of [
    { title: 'today', pick: () => choose('today'), until: '2026-12-26' },
    { title: 'a number of days', pick: () => view.page.locator('[data-notice-days]').fill('3'), until: '2026-12-28' },
    { title: 'until released', pick: () => choose('released'), until: null }
]) {
    test(`how long it lasts chosen anew is what is saved: ${title}`, async () => {
        await wordsChangedYesterday('2026-12-27')
        await pick()
        await expectSaved({ text: WORDS, until })
    })
}

test('how long it lasts chosen and put back changes nothing', async () => {
    await wordsChangedYesterday('2026-12-27')
    await choose('released')
    await choose('days')
    await expectSaved({ text: WORDS })
})

test('a notice whose last day went by while its words were changed is not started again', async () => {
    await lasts('2026-12-25')
    await view.page.locator('[data-notice-edit]').click()
    await day(26)
    await view.page.locator('[data-notice-text]').fill(WORDS)
    await expectSaved({ text: WORDS })
})

test('the last day changed elsewhere meanwhile stays, unless one is chosen here', async () => {
    for (const { pick, changes } of [
        { pick: async () => {}, changes: { text: WORDS } },
        { pick: () => view.page.locator('[data-notice-days]').fill('3'), changes: { text: WORDS, until: '2026-12-27' } }
    ]) {
        await view.page.reload()
        await lasts('2026-12-27')
        await view.page.locator('[data-notice-edit]').click()
        await view.page.locator('[data-notice-text]').fill(WORDS)
        await lasts('2026-12-30')
        await expect(view.page.locator('[data-notice-days]')).toHaveValue('6')
        await expect(view.page.locator('[data-notice-text]')).toHaveValue(WORDS)
        await pick()
        await expectSaved(changes)
    }
})

test('a new notice always says how long it lasts', async () => {
    await view.page.locator('[data-notice-new]').click()
    await view.page.locator('[data-notice-text]').fill('Lunch')
    await view.page.locator('[data-notice-post]').click()
    await expect.poll(() => view.page.evaluate(() => (window as unknown as Probe).posted.map((draft) => draft.until).join())).toBe('2026-12-25')
})

test('the Macs chosen for a new notice are what is posted when no other Mac is listed any more; a change of one never names them', async () => {
    const listMacs = (now: { id: string; name: string }[]): Promise<void> => view.page.evaluate((given) => (window as unknown as Probe).listMacs(given), now)
    const mac = (id: string) => view.page.locator(`[data-notice-mac="${id}"]`)
    const new_ = { text: 'Lunch', target: { all: true }, until: '2026-12-25', requestReply: false }
    for (const { chosen, posted } of [{ chosen: ['this'], posted: { ...new_, macs: 'this' } }, { chosen: ['mini', 'studio'], posted: { ...new_, macs: ['mini', 'studio'] } }, { chosen: [], posted: new_ }]) {
        await view.page.reload()
        await listMacs([{ id: 'mini', name: 'Mini' }, { id: 'studio', name: 'Studio' }])
        await view.page.locator('[data-notice-new]').click()
        await view.page.locator('[data-notice-text]').fill('Lunch')
        await expect(mac('all')).toHaveAttribute('aria-pressed', 'true')
        for (const id of chosen) await mac(id).click()
        await front(false)
        await listMacs([])
        await front(true)
        await expect(mac('mini')).toHaveCount(0)
        // a choice stays where the person can see and change it
        await expect(mac('this')).toHaveCount(chosen.length ? 1 : 0)
        await view.page.locator('[data-notice-post]').click()
        await expect(view.page.locator('[data-notice-form]')).toHaveCount(0)
        expect(await view.page.evaluate(() => (window as unknown as Probe).posted)).toEqual([posted])
    }
    await listMacs([{ id: 'mini', name: 'Mini' }])
    await view.page.locator('[data-notice-edit]').click()
    await view.page.locator('[data-notice-text]').fill(WORDS)
    await expect(mac('this')).toHaveCount(0)
    await expectSaved({ text: WORDS })
})

const row = (id: string) => ({ sessionId: id, name: id, workspaceName: 'Work', state: 'sent' })
const under = (id: string, what: string) => view.page.locator(`[data-notice="${id}"]`).locator(`[data-notice-release${what}]`)
const becomes = (now: object, others?: object[]): Promise<void> => view.page.evaluate(([given, rest]) => (window as unknown as Probe).becomes(given!, rest as object[] | undefined), [now, others] as const)
const released = (): Promise<unknown[]> => view.page.evaluate(() => (window as unknown as Probe).released)
/** Of two notices, the first is about to be released: words for `s1` and `s2`. */
async function releaseWritten(): Promise<void> {
    const other = { id: 'n2', text: 'Another', status: 'active', target: { all: true }, targetLabel: 'All sessions', until: null, createdAt: 2, client: 'app', sessions: [row('s1')], macs: [] }
    await becomes({ sessions: [row('s1'), row('s2'), row('s3')] }, [other])
    await under('n1', '-open').click()
    for (const id of ['s1', 's2']) await under('n1', `-choice="${id}"`).locator('input').click()
    await under('n1', '-text').fill('Use your own again')
}

test('the words and the sessions chosen under Release… are kept, for that notice only', async () => {
    await releaseWritten()
    await front(false)
    await front(true)
    await expect(under('n1', '-text')).toHaveValue('Use your own again')
    await expect(under('n1', '-confirm')).toHaveText('Release and tell 2')
    await expect(under('n2', '-text')).toHaveCount(0)
    await view.page.locator('[data-notice-row="n2"]').click()
    await under('n2', '-open').click()
    await expect(under('n2', '-text')).toHaveValue('')
    await expect(under('n2', '-confirm')).toHaveText('Release')
    await view.page.locator('[data-notice-row="n1"]').click()
    await under('n1', '-confirm').click()
    await expect(view.page.locator('[data-notices-ended] [data-notice-row="n1"]')).toHaveCount(1)
    expect(await released()).toEqual([['n1', ['s1', 's2'], 'Use your own again']])
    await becomes({ status: 'active' })
    await expect(view.page.locator('[data-notices-active] [data-notice-row="n1"]')).toHaveCount(1)
    await under('n1', '-open').click()
    await expect(under('n1', '-text')).toHaveValue('')
    await expect(under('n1', '-confirm')).toHaveText('Release')
})

test('a session closed since it was chosen under Release… is not told', async () => {
    await releaseWritten()
    await front(false)
    await becomes({ sessions: [row('s2'), row('s3')] })
    await front(true)
    await expect(under('n1', '-confirm')).toHaveText('Release and tell 1')
    await under('n1', '-confirm').click()
    await expect.poll(async () => JSON.stringify(await released())).toBe('[["n1",["s2"],"Use your own again"]]')
})

for (const { how, end } of [
    { how: 'cancelled', end: () => under('n1', '').getByRole('button', { name: 'Cancel' }).click() },
    { how: 'whose notice ended', end: () => becomes({ status: 'released' }) },
    { how: 'whose notice was deleted', end: () => becomes({ id: 'n3', sessions: [] }) }
]) {
    test(`a Release… ${how} leaves nothing behind: the page behind is empty again`, async () => {
        await releaseWritten()
        await front(false)
        await expect(view.page.locator('[data-notice-row]')).toHaveCount(2)
        await front(true)
        await end()
        await expect(under('n1', '-text')).toHaveCount(0)
        await front(false)
        await expect(view.page.locator('[data-notice]')).toHaveCount(0)
    })
}

test('notice display hides only the separator and keeps the original for copying and editing', async () => {
    const text = 'Payment update.   \n  Keep this indent.\n\n  And this one.'
    await becomes({ text })
    const body = view.page.locator('[data-notice-body]')
    await expect(view.page.locator('[data-notice-title]')).toHaveText('Payment update.')
    expect(await body.textContent()).toBe('  Keep this indent.\n\n  And this one.')
    await view.page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (value: string) => { document.body.dataset.copied = value } } })
    })
    await view.page.locator('[data-notice-copy]').click()
    expect(await view.page.locator('body').getAttribute('data-copied')).toContain(text)
    await view.page.locator('[data-notice-edit]').click()
    await expect(view.page.locator('[data-notice-text]')).toHaveValue(text)
})

test('notice display drops the space before a same-line body', async () => {
    const rest = '두 칸  유지.\n' + '본문 '.repeat(30)
    await becomes({ text: '이번 주에는 결제 화면을 배포하지 마세요. ' + rest })
    await expect(view.page.locator('[data-notice-body]')).toBeVisible()
    expect(await view.page.locator('[data-notice-body]').textContent()).toBe(rest)
})

test('posting a notice while another is selected picks the new notice when its list arrives late', async () => {
    const old = { id: 'n2', text: 'Earlier', status: 'active', target: { all: true }, targetLabel: 'All sessions', until: null, createdAt: 2, client: 'app', sessions: [], macs: [] }
    await becomes({}, [old])
    await view.page.locator('[data-notice-row="n2"]').click()
    await view.page.locator('[data-notice-new]').click()
    await view.page.locator('[data-notice-text]').fill('Delivery paused')
    await view.page.locator('[data-notice-post]').click()
    await expect(view.page.locator('[data-notice-form]')).toHaveCount(0)
    await becomes({ id: 'new', text: 'Delivery paused', createdAt: 3 }, [{ ...old, id: 'n1' }, old])
    await expect(view.page.locator('[data-notice-row="new"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(view.page.locator('[data-notice="new"]')).toBeVisible()
})
