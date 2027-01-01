import { expect, test, type Page } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2240 — pressing the chosen request again shows all of its text in the list, and once more puts it back. The list is the
 * app's own, with its styles, in a window without the app.
 */

const LONG = 'Please check the garden guide before I share the draft. The new cover shows the greenhouse in spring, and the second page has the map of the beds with the old oak tree. Would you prefer this version or the winter illustration, and may the caption name the photographer?'
const ENTRY = `
import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { InboxList } from '@r/components/Inbox/InboxList'

const LONG = ${JSON.stringify(LONG)}
const at = Date.now()
const row = (id: string, text: string, i: number, read = false) => ({ id, text, sessionId: 's', kind: 'review', client: 'test', at: at - i * 60000, createdAt: at, readAt: read ? at : undefined })
const few = [row('a', LONG, 0), row('b', LONG, 1), row('c', 'Short one', 2), row('d', LONG, 3), row('e', 'Another short one', 4)]
const many = Array.from({ length: 40 }, (_, i) => row('m' + i, LONG, i))
const reads: string[] = []
const picks: string[] = []
function Page() {
    const [requests, setRequests] = useState(few)
    const [picked, setPicked] = useState('a')
    const [width, setWidth] = useState(300)
    const [drawer, setDrawer] = useState(false)
    const [query, setQuery] = useState('')
    const find = useRef(null)
    Object.assign(window, { reads, picks, setWidth, setDrawer, showMany: () => { setRequests(many); setPicked('m0') }, api: {
        getResourceMacs: async () => ({ here: 'Here' }),
        markInboxRead: async (id: string) => { reads.push(id) }
    } })
    return <div {...(drawer ? { 'data-inbox-list-drawer': '' } : {})} className="flex flex-col bg-ds-page text-ds-ink" style={{ width, height: 560 }}>
        <InboxList requests={requests as never} sessions={new Map([['s', { id: 's', name: 'Garden guide' }]]) as never}
            picked={picked} pick={id => { picks.push(id); setPicked(id) }} find={find} query={query} setQuery={setQuery} />
    </div>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

interface InPage {
    reads: string[]
    picks: string[]
    setWidth: (width: number) => void
    setDrawer: (drawer: boolean) => void
    showMany: () => void
}

let view: ComponentPage
let page: Page
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    page = view.page
    page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await page.mouse.move(880, 690)
    await page.reload()
    await expect(row('a')).toBeVisible()
})
test.afterAll(async () => view.close())

const row = (id: string) => page.locator(`[data-inbox-request="${id}"]`)
const list = () => page.getByTestId('inbox-body')
const inPage = (key: 'reads' | 'picks') => page.evaluate(k => (window as unknown as InPage)[k], key)
const topOf = async (id: string) => (await row(id).boundingBox())!.y
const isCut = (id: string) => row(id).locator('[data-inbox-text]').evaluate(el => el.scrollHeight > el.clientHeight + 4)
const press = async () => { await page.mouse.down(); await page.mouse.up() }
/** the frames in which Chrome's own scroll anchoring would still move the list */
const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))

async function expectOpen(id: string): Promise<void> {
    await expect(row(id)).toHaveAttribute('aria-expanded', 'true')
    await expect(row(id)).toHaveAttribute('aria-pressed', 'true')
    expect(await isCut(id)).toBe(false)
}

async function expectClosed(id: string): Promise<void> {
    await expect(row(id)).not.toHaveAttribute('aria-expanded', 'true')
    expect(await isCut(id)).toBe(true)
}

test('T2240 the chosen row opens on a press and closes on the next, and its top stays', async () => {
    await expect(row('a')).toHaveAttribute('aria-expanded', 'false')
    await expectClosed('a')
    const top = await topOf('a')
    await row('a').click()
    await expectOpen('a')
    expect(await topOf('a')).toBe(top)
    await row('a').click()
    await expectClosed('a')
    expect(await topOf('a')).toBe(top)
    expect(await inPage('picks')).toEqual([])
})

test('T2240 the first press on another row only chooses it, and the open one closes', async () => {
    await row('a').click()
    await row('d').click()
    await expectClosed('a')
    await expectClosed('d')
    await expect(row('a')).not.toHaveAttribute('aria-expanded')
    await expect(row('d')).toHaveAttribute('aria-expanded', 'false')
    await row('a').click()
    await expectClosed('a')
})

test('T2240 a text that fits has nothing to open', async () => {
    await row('c').click()
    const { height } = (await row('c').boundingBox())!
    await expect(row('c')).not.toHaveAttribute('aria-expanded')
    await row('c').click()
    await expect(row('c')).not.toHaveAttribute('aria-expanded')
    expect((await row('c').boundingBox())!.height).toBe(height)
})

test('T2240 a wider or narrower list says anew whether there is more', async () => {
    const setWidth = (width: number) => page.evaluate(w => (window as unknown as InPage).setWidth(w), width)
    await setWidth(2400)
    await expect(row('a')).not.toHaveAttribute('aria-expanded')
    await setWidth(224)
    await expect(row('a')).toHaveAttribute('aria-expanded', 'false')
})

test('T2240 Enter and Space do the same, and the arrows choose without opening', async () => {
    await row('a').focus()
    await page.keyboard.press('Enter')
    await expectOpen('a')
    await page.keyboard.press('Space')
    await expectClosed('a')
    await page.keyboard.press('Space')
    await expectOpen('a')
    await page.keyboard.press('ArrowDown')
    await expect(row('b')).toBeFocused()
    await expectClosed('a')
    await expectClosed('b')
    await list().focus()
    await page.keyboard.press('ArrowDown')
    await expect(row('a')).toBeFocused()
    await row('d').focus()
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    await expect(row('b')).toBeFocused()
    await row('c').focus()
    await page.keyboard.press('ArrowUp')
    await expect(row('b')).toBeFocused()
    await expectClosed('b')
})

test('T2240 closing a row under a still pointer never reads or chooses the one that came up', async () => {
    await row('a').click()
    const check = row('c').locator('..').getByRole('button', { name: 'Mark as read' })
    const open = (await row('a').boundingBox())!
    const { x, width } = (await check.boundingBox())!
    await page.mouse.move(x + width / 2, open.y + open.height - 6)
    await press()
    await expectClosed('a')
    const under = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('li')?.querySelector('[data-inbox-request]')?.getAttribute('data-inbox-request'), [x + width / 2, open.y + open.height - 6])
    expect(under).not.toBe('a')
    for (const wait of [0, 900]) {
        await page.waitForTimeout(wait)
        await press()
    }
    expect(await inPage('reads')).toEqual([])
    expect(await inPage('picks')).toEqual([])
    await expect(row('a')).toHaveAttribute('aria-pressed', 'true')
    await check.click()
    expect(await inPage('reads')).toEqual(['c'])
})

test('T2240 choosing a row below the open one and pressing again never lands on a third', async () => {
    await row('a').click()
    const box = (await row('b').boundingBox())!
    await page.mouse.move(box.x + box.width - 20, box.y + box.height - 8)
    await press()
    await expectClosed('a')
    await press()
    await page.waitForTimeout(900)
    await press()
    expect(await inPage('reads')).toEqual([])
    expect(await inPage('picks')).toEqual(['b'])
})

test('T2240 after the wheel or a move, the same place is a new press', async () => {
    await row('a').click()
    const open = (await row('a').boundingBox())!
    const y = open.y + open.height - 6
    await page.mouse.move(open.x + 60, y)
    await press()
    await expectClosed('a')
    await page.mouse.wheel(0, 1)
    await press()
    expect((await inPage('picks')).length).toBe(1)
})

test('T2240 in a scrolled list the pressed row stays where it is, open, closed or chosen', async () => {
    await page.evaluate(() => (window as unknown as InPage).showMany())
    await expect(row('m0')).toHaveAttribute('aria-expanded', 'false')
    await row('m12').click()
    for (const offset of [-20, 0, 130]) {
        await list().evaluate((el, by) => {
            const top = document.querySelector('[data-inbox-request="m12"]')!.getBoundingClientRect().top
            el.scrollTop += top - el.getBoundingClientRect().top - by
        }, offset)
        await settle()
        const top = await topOf('m12')
        await row('m12').press('Enter')
        await settle()
        await expectOpen('m12')
        expect(Math.abs(await topOf('m12') - top), `opened at ${offset}`).toBeLessThan(1.01)
        await row('m12').press('Enter')
        await settle()
        await expectClosed('m12')
        expect(Math.abs(await topOf('m12') - top), `closed at ${offset}`).toBeLessThan(1.01)
    }
    await row('m12').press('Enter')
    await expectOpen('m12')
    const next = await topOf('m13')
    await row('m13').click()
    await settle()
    await expectClosed('m12')
    expect(Math.abs(await topOf('m13') - next)).toBeLessThan(1.01)
})

test('T2240 in the narrow window\'s drawer a press still goes to the request', async () => {
    await page.evaluate(() => (window as unknown as InPage).setDrawer(true))
    await expect(row('a')).not.toHaveAttribute('aria-expanded')
    await row('a').click()
    expect(await inPage('picks')).toEqual(['a'])
    await expectClosed('a')
})
