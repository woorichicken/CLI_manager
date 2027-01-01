import { expect, test, type Locator, type Page } from '@playwright/test'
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
import { replyDrafts } from '@r/components/Inbox/InboxReply'
import { onShowHostLoginEnded } from '@r/utils/showHostLoginEnded'
import { ABOUT_THIS_MAC } from '../../shared/sharedInbox'

const LONG = ${JSON.stringify(LONG)}
const at = Date.now()
const row = (id: string, text: string, i: number, read = false) => ({ id, text, sessionId: 's', kind: 'review', client: 'test', at: at - i * 60000, createdAt: at, readAt: read ? at : undefined })
const few = [row('a', LONG, 0), row('b', LONG, 1), row('c', 'Short one', 2), row('d', LONG, 3), row('e', 'Another short one', 4)]
const many = Array.from({ length: 40 }, (_, i) => row('m' + i, LONG, i))
const reads: string[] = []
const picks: string[] = []
const login = { ...row('login', LONG, 0), sessionId: ABOUT_THIS_MAC, macName: 'This Mac' }
let shown = 0
onShowHostLoginEnded(() => { shown++ })
function Page() {
    const [requests, setRequests] = useState(few)
    const [picked, setPicked] = useState('a')
    const [width, setWidth] = useState(300)
    const [height, setHeight] = useState(560)
    const [drawer, setDrawer] = useState(false)
    const [query, setQuery] = useState('')
    const find = useRef(null)
    Object.assign(window, { reads, picks, timesShown: () => shown,
        writeReply: (id: string, words: number) => { replyDrafts.set(id, { text: 'Use the blue cover with the greenhouse. '.repeat(9) }); setRequests([row('a', 'garden guide draft '.repeat(words), 0), ...few.slice(1)]) }, askLogin: () => setRequests([...few, login]), setWidth, setHeight, setDrawer, askAnew: () => setRequests(now => [row('new', 'A new one', -1), ...now]), showMany: () => { setRequests(many); setPicked('m0') }, api: {
        getResourceMacs: async () => ({ here: 'Here' }),
        markInboxRead: async (id: string) => { reads.push(id) }
    } })
    return <div {...(drawer ? { 'data-inbox-list-drawer': '' } : {})} className="flex flex-col bg-ds-page text-ds-ink" style={{ width, height }}>
        <InboxList requests={requests as never} sessions={new Map([['s', { id: 's', name: 'Garden guide' }]]) as never}
            picked={picked} pick={(id, resume) => { picks.push(resume ? 'reply to ' + id : id); setPicked(id) }} find={find} query={query} setQuery={setQuery} />
    </div>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

interface InPage {
    reads: string[]
    picks: string[]
    setWidth: (width: number) => void
    setHeight: (height: number) => void
    setDrawer: (drawer: boolean) => void
    askAnew: () => void
    showMany: () => void
    askLogin: () => void
    timesShown: () => number
    writeReply: (id: string, words: number) => void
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

const checkOf = (id: string) => row(id).locator('..').getByRole('button', { name: 'Mark as read' })
/** whose row or check a press there would reach now */
const under = (x: number, y: number) => page.evaluate(([px, py]) => {
    const button = document.elementFromPoint(px, py)?.closest('button')
    const id = button?.closest('li')?.querySelector('[data-inbox-request]')?.getAttribute('data-inbox-request')
    return button?.hasAttribute('data-inbox-request') ? id : `check of ${id}`
}, [x, y])
const closedHeight = () => list().evaluate(el => el.lastElementChild!.getBoundingClientRect().bottom - el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).paddingBottom))

const middleOf = async (target: Locator) => {
    const box = (await target.boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

for (const comesUp of ['b', 'check of b']) {
    test(`T2240 closing a row over «${comesUp}»: the second click of a double-click is dropped, a slow one counts`, async () => {
        const { x, y } = await middleOf(comesUp === 'b' ? row('b') : checkOf('b'))
        await row('a').click()
        expect(await under(x, y)).toBe('a')
        await page.mouse.dblclick(x, y)
        await expectClosed('a')
        expect(await under(x, y)).toBe(comesUp)
        expect(await inPage('reads')).toEqual([])
        expect(await inPage('picks')).toEqual([])
        await expect(row('a')).toBeFocused()
        await page.waitForTimeout(900)
        await press()
        expect(await inPage('reads')).toEqual(comesUp === 'b' ? [] : ['b'])
        expect(await inPage('picks')).toEqual(comesUp === 'b' ? ['b'] : [])
    })
}

test('T2240 a double-click that scrolls the row\'s own check under the pointer does not read it', async () => {
    const { x, y } = await middleOf(checkOf('a'))
    const fits = await closedHeight() + await list().evaluate(el => el.getBoundingClientRect().top)
    await page.evaluate(h => (window as unknown as InPage).setHeight(h), fits)
    await row('a').click()
    await list().evaluate(el => { el.scrollTop = el.scrollHeight })
    await settle()
    expect(await under(x, y)).toBe('a')
    await page.mouse.dblclick(x, y)
    await expectClosed('a')
    expect(await under(x, y)).toBe('check of a')
    expect(await inPage('reads')).toEqual([])
})

test('T2240 choosing a row below the open one with a double-click never lands on a third', async () => {
    await row('a').click()
    const box = (await row('b').boundingBox())!
    await page.mouse.dblclick(box.x + 60, box.y + box.height - 8)
    await expectClosed('a')
    expect(await under(box.x + 60, box.y + box.height - 8)).not.toBe('b')
    expect(await inPage('picks')).toEqual(['b'])
    expect(await inPage('reads')).toEqual([])
})

test('T2240 with the open row closed again, a double-click elsewhere counts twice: it chooses a row and opens it', async () => {
    await row('a').click()
    await row('a').click()
    await expectClosed('a')
    await row('d').dblclick()
    await expectOpen('d')
    expect(await inPage('picks')).toEqual(['d'])
})

test('T2240 a double-click on an unsent reply below the open row opens it and reads no other request', async () => {
    const reply = row('b').locator('..').getByTestId('inbox-reply-kept')
    const aim = async (): Promise<{ x: number; y: number; check: string }> => {
        for (let words = 8; words < 30; words++) {
            await page.evaluate(n => (window as unknown as InPage).writeReply('b', n), words)
            await expect(row('a')).toHaveAttribute('aria-expanded', 'false')
            const checks = await Promise.all(['c', 'd', 'e'].map(async id => ({ id, ...await middleOf(checkOf(id)) })))
            await row('a').click()
            await expectOpen('a')
            const box = (await reply.boundingBox())!
            const check = checks.find(({ y }) => y > box.y + 3 && y < box.y + box.height - 3)
            if (check) return { x: check.x, y: check.y, check: check.id }
            await row('a').click()
        }
        throw new Error('no check comes up under the reply')
    }
    const { x, y, check } = await aim()
    expect(await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.getAttribute('data-testid'), [x, y])).toBe('inbox-reply-kept')
    await page.mouse.dblclick(x, y)
    await expectClosed('a')
    expect(await under(x, y)).toBe(`check of ${check}`)
    expect(await inPage('reads')).toEqual([])
    expect(await inPage('picks')).toEqual(['reply to b'])
})

test('T2240 in a scrolled list an unsent reply that closes the row above stays where it was pressed', async () => {
    const reply = row('m13').locator('..').getByTestId('inbox-reply-kept')
    await page.evaluate(() => { (window as unknown as InPage).writeReply('m13', 1); (window as unknown as InPage).showMany() })
    await row('m12').click()
    await row('m12').click()
    await expectOpen('m12')
    await reply.scrollIntoViewIfNeeded()
    await settle()
    const { x, y } = await middleOf(reply)
    await page.mouse.click(x, y)
    await settle()
    await expectClosed('m12')
    expect(Math.abs((await middleOf(reply)).y - y)).toBeLessThan(1.01)
    expect(await inPage('picks')).toEqual(['m12', 'reply to m13'])
})

test('T2240 a request that comes in above an open row is pressed without moving the pointer first', async () => {
    const { x, y } = await middleOf(checkOf('a'))
    await page.mouse.move(x - 120, y)
    await press()
    await expectOpen('a')
    await page.evaluate(() => (window as unknown as InPage).askAnew())
    await expect(row('new')).toBeVisible()
    expect(await under(x - 120, y)).toBe('new')
    await page.waitForTimeout(900)
    await press()
    expect(await inPage('picks')).toEqual(['new'])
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
        const listTop = (await list().boundingBox())!.y
        expect(Math.abs(await topOf('m12') - Math.max(top, listTop)), `closed at ${offset}`).toBeLessThan(1.01)
    }
    await row('m12').press('Enter')
    await expectOpen('m12')
    const next = await topOf('m13')
    await row('m13').click()
    await settle()
    await expectClosed('m12')
    expect(Math.abs(await topOf('m13') - next)).toBeLessThan(1.01)
})

for (const how of ['mouse', 'Enter', 'the next row'] as const) {
    test(`T2240 a row read to its end is in sight once it closes (${how})`, async () => {
        await page.evaluate(() => (window as unknown as InPage).showMany())
        await row('m12').click()
        await row('m12').click()
        await expectOpen('m12')
        const box = (await list().boundingBox())!
        await list().evaluate((el, top) => { el.scrollTop += document.querySelector('[data-inbox-request="m12"]')!.getBoundingClientRect().bottom - top - 24 }, box.y)
        await settle()
        expect(await topOf('m12')).toBeLessThan(box.y - 60)
        if (how === 'Enter') await row('m12').evaluate(el => el.focus({ preventScroll: true }))
        if (how === 'Enter') await page.keyboard.press('Enter')
        else await page.mouse.click(box.x + 80, box.y + (how === 'mouse' ? 12 : 44))
        await settle()
        await expectClosed('m12')
        const pressed = (await row(how === 'the next row' ? 'm13' : 'm12').boundingBox())!
        expect(pressed.y).toBeGreaterThanOrEqual(box.y - 1)
        expect(pressed.y + pressed.height).toBeLessThanOrEqual(box.y + box.height + 1)
        expect(await inPage('picks')).toEqual(how === 'the next row' ? ['m12', 'm13'] : ['m12'])
    })
}

test('T2240 the row about this Mac\'s ended login opens its band on every press and never its text', async () => {
    const shown = () => page.evaluate(() => (window as unknown as InPage).timesShown())
    await page.evaluate(() => (window as unknown as InPage).askLogin())
    await row('a').click()
    await expectOpen('a')
    for (const times of [1, 2, 3]) {
        await row('login').click()
        await expect(row('login')).toHaveAttribute('aria-pressed', 'true')
        await expect(row('login')).not.toHaveAttribute('aria-expanded')
        expect(await isCut('login')).toBe(true)
        expect(await shown()).toBe(times)
    }
    await expectClosed('a')
    await row('login').press('Enter')
    expect(await shown()).toBe(4)
    expect(await isCut('login')).toBe(true)
})

test('T2240 in the narrow window\'s drawer a press still goes to the request', async () => {
    await page.evaluate(() => (window as unknown as InPage).setDrawer(true))
    await expect(row('a')).not.toHaveAttribute('aria-expanded')
    await row('a').click()
    expect(await inPage('picks')).toEqual(['a'])
    await expectClosed('a')
})
