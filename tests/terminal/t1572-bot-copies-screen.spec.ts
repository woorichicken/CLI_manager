import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1572 — decision 0041: the bot screen shows the notes of the Mac an entry leads to now, not of the one it led to before. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { BotsPage } from '@r/components/Bots/BotsPage'
import { reloadRemoteBots } from '@r/hooks/useRemoteBots'

document.hasFocus = () => true
let host = { hostId: 'h', hostName: 'Desk', host: 'desk' }
// the copy kept here now
let kept = { owner: 'desk', mark: '1', asOf: 1 }
const waiting = []
const api = {
    listBots: async () => ({ root: '', bots: [] }),
    listRemoteBots: async () => [{ ...host, problem: 'does not answer', ...(kept ? { copied: [{ name: 'courier', ...kept }] } : {}), bots: kept ? [{ name: 'courier', sessionId: null, openItems: 0, needsYou: 0, copy: true }] : [] }],
    listCrons: async () => ({ success: true, data: { crons: [] } }),
    getSharedWork: async () => ({ macs: [], items: [] }),
    remoteBotDetails: () => new Promise((resolve) => waiting.push(resolve)),
    getChecklists: async () => [], getRemoteSessionStates: async () => ({}), getHostCatalog: async () => ({ hosts: [] }), listRemoteBotItems: async () => ({ items: [], problem: null }),
    getBotWebhooks: async () => ({ enabled: false, port: 0, running: false, hooks: [] })
}
const known = new Proxy(api, { get: (all, name: string) => all[name] ?? (name.startsWith('on') ? () => () => {} : async () => null) })
const tidied = { lines: 1, tidiedAt: 1, canUndo: true, changedSinceTidy: false }
const original = (at: string, text: string) => ({ memory: tidied, crons: null, webhooks: null, problems: {}, readAt: 1, host: at, details: { name: 'courier', home: '/bots/courier', command: 'claude', commandFromConfig: false, soul: null, memory: { text, truncated: false, revision: 'abcdef01' } } })
const said = (at: string, text: string) => ({ memory: null, details: null, crons: null, webhooks: null, problems: {}, readAt: 1, host: at, copy: kept && { ...kept, owner: at, goesAt: Date.now() + 2e9, soul: null, memory: { text, cut: false, changedAt: 1 } } })
Object.assign(window, {
    api: known,
    asked: () => waiting.length,
    // every question under way is answered so
    answerAll: (at: string, text: string) => { for (const answer of waiting.splice(0)) answer(said(at, text)) },
    // the question at place turn of those under way is answered so
    answerOne: (turn: number, text: string, isOriginal: boolean, isTidied = false) => waiting.splice(turn, 1)[0]({ ...(isOriginal ? original : said)('desk', text), ...(isTidied ? { memory: tidied } : {}) }),
    answerCopy: (owner: string, text: string) => { const read = said('desk', text); waiting.splice(0, 1)[0]({ ...read, copy: { ...read.copy, owner } }) },
    keep: (copy, hostName) => { kept = copy; host = { ...host, hostName }; reloadRemoteBots() },
    moveEntry: () => { host = { hostId: 'h', hostName: 'Office', host: 'office' }; kept = { ...kept, owner: 'office' }; window.dispatchEvent(new Event('focus')) }
})
createRoot(document.getElementById('root')!).render(<BotsPage active workspaces={[]} onShowSession={() => {}} onBack={() => {}} />)
`

interface Kept { owner: string; mark: string; asOf: number }
interface Probe { asked(): number; answerAll(at: string, text: string): void; answerOne(turn: number, text: string, isOriginal: boolean, isTidied?: boolean): void; answerCopy(owner: string, text: string): void; keep(copy: Kept | null, hostName: string): void; moveEntry(): void }

let view: ComponentPage
const open = async (entry: string): Promise<void> => {
    view = await openComponentPage(entry)
    view.page.setDefaultTimeout(5_000)
}
test.afterEach(async () => view.close())

test('T1572 the entry got another address: the copy from before goes at once, and its late answer is not shown', async () => {
    await open(ENTRY)
    const { page } = view
    const answerAll = (at: string, text: string): Promise<void> => page.evaluate(([to, words]) => (window as unknown as Probe).answerAll(to, words), [at, text])
    const memory = page.locator('[data-bot-section="memory"]')
    await expect.poll(asked).toBeGreaterThan(0)
    await answerAll('desk', 'notes of Desk')
    await expect(memory).toContainText('notes of Desk')
    await page.evaluate(() => (window as unknown as Probe).moveEntry())
    await expect(page.locator('[data-bots-page-row="h/courier"]')).toContainText('Office')
    await expect(memory).not.toContainText('notes of Desk')
    await expect.poll(asked).toBeGreaterThan(0)
    await answerAll('desk', 'notes of Desk, late')
    await page.waitForTimeout(100)
    await expect(memory).not.toContainText('notes of Desk')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(asked).toBeGreaterThan(0)
    await answerAll('office', 'notes of Office')
    await expect(memory).toContainText('notes of Office')
})

const asked = (): Promise<number> => view.page.evaluate(() => (window as unknown as Probe).asked())
const answerOne = (turn: number, text: string, isOriginal: boolean, isTidied = false): Promise<void> =>
    view.page.evaluate(([at, words, whole, undoable]) => (window as unknown as Probe).answerOne(at, words, whole, undoable), [turn, text, isOriginal, isTidied] as const)
/** One question about the bot is under way after it. */
const openAndAsk = async (): Promise<void> => {
    await open(ENTRY)
    await expect(view.page.locator('[data-bots-page-row="h/courier"]')).toHaveCount(1)
    await expect.poll(asked).toBeGreaterThan(0)
    while (await asked() > 1) await answerOne(0, 'before', false)
}
const keep = (copy: Kept | null, hostName = 'Desk'): Promise<void> => view.page.evaluate(([now, name]) => (window as unknown as Probe).keep(now, name), [copy, hostName] as const)
const askAgain = async (): Promise<void> => {
    const before = await asked()
    await view.page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(asked).toBe(before + 1)
}

test('T1572 the bot row marks the current page and only a known home can be copied', async () => {
    await openAndAsk()
    const { page } = view
    const row = page.locator('[data-bots-page-row="h/courier"]')
    await expect(row).toHaveAttribute('aria-current', 'true')
    expect(await row.getAttribute('aria-pressed')).toBeNull()
    const copy = page.getByRole('button', { name: 'Copy home folder', exact: true })
    await expect(copy).toHaveCount(0)
    await answerOne(0, 'the original', true)
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: async (text: string) => { document.body.dataset.copied = text } }
        })
    })
    await copy.click()
    await expect(page.locator('body')).toHaveAttribute('data-copied', '/bots/courier')
    await askAgain()
    await answerOne(0, 'notes only', false)
    await expect(page.locator('[data-bot-section="memory"]')).toContainText('notes only')
    await expect(copy).toHaveCount(0)
})

test('T1572 a copy that is kept no longer leaves the screen it is open on', async () => {
    await openAndAsk()
    await answerOne(0, 'notes of Desk', false)
    const memory = view.page.locator('[data-bot-section="memory"]')
    await expect(memory).toContainText('notes of Desk')
    await keep(null)
    await expect(memory).not.toContainText('notes of Desk')
    await expect(view.page.locator('[data-bot-copy]')).toHaveCount(0)
    await expect(view.page.locator('[data-bot-detail-state]')).toHaveText('Whether it is awake is not known.')
    expect(await asked(), 'no Mac was asked for it').toBe(0)
})

for (const { what, next, hostName } of [
    { what: 'of the same Mac', next: { owner: 'desk', mark: '2', asOf: 2 }, hostName: 'Desk' },
    { what: 'of another Mac at that address', next: { owner: 'mini', mark: '1', asOf: 1 }, hostName: 'Mini' }
]) for (const isGoneFirst of [true, false]) {
    test(`T1572 another copy ${what}${isGoneFirst ? ', after there was none' : ''}: the one read before is not shown for it, and it is read once`, async () => {
        await openAndAsk()
        await answerOne(0, 'notes of Desk', false)
        const memory = view.page.locator('[data-bot-section="memory"]')
        await expect(memory).toContainText('notes of Desk')
        if (isGoneFirst) {
            await keep(null)
            await expect(memory).not.toContainText('notes of Desk')
        }
        await keep(next, hostName)
        await expect.poll(asked).toBe(1)
        await view.page.waitForTimeout(200)
        await expect(memory).not.toContainText('notes of Desk', { timeout: 1 })
        expect(await asked()).toBe(1)
        await view.page.evaluate(([owner]) => (window as unknown as Probe).answerCopy(owner, 'the notes now'), [next.owner])
        await expect(memory).toContainText('the notes now')
        await view.page.waitForTimeout(200)
        expect(await asked(), 'no more reads').toBe(0)
    })
}

test('T1572 the same notes at a later time stay on the screen, with that time, and are not read again', async () => {
    await openAndAsk()
    await answerOne(0, 'notes of Desk', false)
    const line = view.page.locator('[data-bot-section="memory"] [data-bot-copy]')
    await expect(line).toBeVisible()
    await view.page.evaluate(() => {
        const page = document.querySelector('[data-bots-page]')!
        Object.assign(window, { wentAway: 0 })
        new MutationObserver(() => { if (!page.textContent!.includes('notes of Desk')) (window as unknown as { wentAway: number }).wentAway++ }).observe(page, { childList: true, subtree: true, characterData: true })
    })
    let before = await line.innerText()
    for (const days of [3, 2, 1]) {
        await keep({ owner: 'desk', mark: '1', asOf: Date.now() - days * 86_400_000 })
        await expect(line).not.toHaveText(before)
        before = await line.innerText()
    }
    expect(await view.page.evaluate(() => (window as unknown as { wentAway: number }).wentAway)).toBe(0)
    expect(await asked()).toBe(0)
})

test('T1572 an earlier read of the same bot changes nothing shown by a later one; a later one that fails shows the copy', async () => {
    await openAndAsk()
    await askAgain()
    const memory = view.page.locator('[data-bot-section="memory"]')
    await answerOne(1, 'the original', true)
    await expect(memory).toContainText('the original')
    await answerOne(0, 'an old copy', false)
    await view.page.waitForTimeout(100)
    await expect(memory).toContainText('the original', { timeout: 1 })
    await askAgain()
    await answerOne(0, 'the copy now', false)
    await expect(memory).toContainText('the copy now')
})

test('T1572 Undo is off beside a copy, also when that Mac told of a tidy-up, and on beside the original', async () => {
    await openAndAsk()
    await answerOne(0, 'a copy', false, true)
    await expect(view.page.locator('[data-bot-section="memory"]')).toContainText('a copy')
    const undo = view.page.locator('[data-bot-detail-undo]')
    await expect(undo).toBeDisabled()
    await askAgain()
    await answerOne(0, 'the original', true)
    await expect(undo).toBeEnabled()
})

/** A bot here and one on each of two Macs, every note read at once; an Undo ends when the test says so. */
const UNDO_ENTRY = `
import { createRoot } from 'react-dom/client'
import { BotsPage } from '@r/components/Bots/BotsPage'
import { reloadRemoteBots } from '@r/hooks/useRemoteBots'

document.hasFocus = () => true
const memory = { lines: 1, tidiedAt: 1, canUndo: true, changedSinceTidy: false }
let hosts = [{ hostId: 'h-desk', hostName: 'Desk', host: 'desk' }, { hostId: 'h-office', hostName: 'Office', host: 'office' }]
const read = []
let endUndo
const undo = () => new Promise((resolve) => { endUndo = () => resolve({ ok: true, lines: 1 }) })
const details = (name, text) => ({ name, home: '/bots/' + name, command: 'claude', commandFromConfig: false, soul: null, memory: { text, truncated: false, revision: 'abcdef01' } })
const api = {
    listBots: async () => ({ root: '', bots: ['alpha', 'bravo'].map((name) => ({ name, home: '/bots/' + name, sessionId: null, openItems: 0, needsYou: 0, memory })) }),
    botDetails: async (name) => { read.push(name); return { ok: true, details: details(name, 'notes of ' + name) } },
    listRemoteBots: async () => hosts.map((host) => ({ ...host, problem: null, bots: [{ name: 'courier', sessionId: null, openItems: 0, needsYou: 0 }] })),
    remoteBotDetails: async (hostId, name) => {
        read.push(hostId)
        const host = hosts.find((entry) => entry.hostId === hostId)
        const rest = { crons: null, webhooks: null, readAt: 1 }
        return host ? { ...rest, host: host.host, memory, details: details(name, 'notes on ' + host.hostName), problems: {} } : { ...rest, memory: null, details: null, problems: { details: 'no longer on', memory: 'no longer on' } }
    },
    undoBotMemoryTidy: undo, undoRemoteBotMemoryTidy: undo,
    listCrons: async () => ({ success: true, data: { crons: [] } }),
    getSharedWork: async () => ({ macs: [], items: [] }),
    getChecklists: async () => [], getRemoteSessionStates: async () => ({}), getHostCatalog: async () => ({ hosts: [] }), listRemoteBotItems: async () => ({ items: [], problem: null }),
    getBotWebhooks: async () => ({ enabled: false, port: 0, running: false, hooks: [] })
}
Object.assign(window, {
    api: new Proxy(api, { get: (all, name: string) => all[name] ?? (name.startsWith('on') ? () => () => {} : async () => null) }),
    undoWaits: () => !!endUndo, endUndo: () => endUndo(),
    timesRead: (what) => read.filter((entry) => entry === what).length,
    removeDesk: () => { hosts = hosts.slice(1); reloadRemoteBots() }
})
createRoot(document.getElementById('root')!).render(<BotsPage active workspaces={[]} onShowSession={() => {}} onBack={() => {}} />)
`

test('T1572 a bot listed on both Macs has room for its second line', async () => {
    view = await openComponentPage(UNDO_ENTRY, { appStyles: true })
    const { page } = view
    const row = page.locator('[data-bots-page-row="h-desk/courier"]')
    await expect(row.locator('[data-bots-page-also-on]')).toHaveText('Also on Office')
    await expect(row).toHaveCSS('height', '52px')
    await expect(page.locator('[data-bots-page-row="alpha"]')).toHaveCSS('height', '36px')
})

interface UndoProbe { undoWaits(): boolean; endUndo(): void; timesRead(what: string): number; removeDesk(): void }

for (const { what, row, read, notes, isRemoved } of [
    { what: 'a bot of this Mac', row: 'alpha', read: 'alpha', notes: 'notes of alpha', isRemoved: false },
    { what: 'a bot of a Mac whose entry is gone since', row: 'h-desk/courier', read: 'h-desk', notes: 'notes on Desk', isRemoved: true }
]) for (const [next, shown] of [['bravo', 'notes of bravo'], ['h-office/courier', 'notes on Office']]) {
    test(`T1572 an Undo of ${what} ends after ${next} was picked: the notes shown stay`, async () => {
        await open(UNDO_ENTRY)
        const { page } = view
        const memory = page.locator('[data-bot-section="memory"]')
        await page.locator(`[data-bots-page-row="${row}"]`).click()
        await expect(memory).toContainText(notes)
        await page.locator('[data-bot-detail-undo]').click()
        await expect.poll(() => page.evaluate(() => (window as unknown as UndoProbe).undoWaits())).toBe(true)
        await page.locator(`[data-bots-page-row="${next}"]`).click()
        await expect(memory).toContainText(shown)
        if (isRemoved) {
            await page.evaluate(() => (window as unknown as UndoProbe).removeDesk())
            await expect(page.locator(`[data-bots-page-row="${row}"]`)).toHaveCount(0)
        }
        const times = (): Promise<number> => page.evaluate((of) => (window as unknown as UndoProbe).timesRead(of), read)
        const before = await times()
        await page.evaluate(() => (window as unknown as UndoProbe).endUndo())
        await expect.poll(times).toBeGreaterThan(before)
        await page.waitForTimeout(100)
        await expect(memory).toContainText(shown, { timeout: 1 })
    })
}
