import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { resizeMainWindow } from './helpers'
import { entry, withMacs, type TestMac } from './fixtures/group-macs'

/**
 * T2031 — decision 0042 in real apps of one group: another Mac's list is chosen in Settings and followed, stays in use while
 * that Mac is away, and the own list is back. The Settings are open while the group is made. With `T2031_OLD_APP_ROOT` (an
 * older build) a third Mac owns the list for a while. On a build without it
 * (`CLIMANAGER_TEST_APP_ROOT`) it fails where the list should be chosen. `T2031_SHOTS=<folder>` keeps the Settings window;
 * with `T2031_BEFORE=1` an older build's, and nothing else.
 */

const shots = process.env.T2031_SHOTS
const oldRoot = process.env.T2031_OLD_APP_ROOT

async function shot(mac: TestMac, name: string, part = 'quick-reply-source'): Promise<void> {
    if (!shots) return
    fs.mkdirSync(shots, { recursive: true })
    for (const width of [900, 1280]) {
        await resizeMainWindow(mac.ctx.app, width, 800)
        await expect.poll(() => mac.ctx.page.evaluate(() => innerWidth)).toBe(width)
        await mac.ctx.page.getByTestId(part).evaluate((el) => el.scrollIntoView({ block: 'center' }))
        await mac.ctx.page.screenshot({ path: path.join(shots, `${name}-${width}.png`) })
    }
}

async function openChatSettings(page: Page): Promise<void> {
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByRole('button', { name: 'Chat', exact: true }).last().click()
    await expect(page.getByTestId('chat-view-settings')).toBeVisible()
}

const BOOK = ['continue', 'run the tests', 'ship it', 'show me before you push']
const MINI = ['retry', 'open a PR']

test('T2031 before: the older build', async () => {
    test.skip(!process.env.T2031_BEFORE, 'only for the pictures')
    await withMacs({ MacBook: {} }, async ({ MacBook }) => {
        await MacBook.call('PATCH', '/v1/settings', { chat: { quickReplies: BOOK, quickReplyColors: { 'ship it': 'green' }, showQuickReplies: true } })
        await openChatSettings(MacBook.ctx.page)
        await shot(MacBook, 'before', 'quick-reply-editor')
    })
})

test('T2031 one Mac owns the list, the others use it', async () => {
    test.skip(!!process.env.T2031_BEFORE, 'only for the pictures')
    test.setTimeout(240_000)
    const names = ['MacBook', 'Office mini', ...(oldRoot ? ['Old Mac'] : [])]
    const plans = Object.fromEntries(names.map((name) => [name, { remoteHosts: names.filter((other) => other !== name).map((other) => entry(other)), ...(name === 'Old Mac' ? { appRoot: oldRoot } : {}) }]))
    await withMacs(plans, async (macs) => {
        const { MacBook: book, 'Office mini': office, 'Old Mac': old } = macs
        const texts = async (mac: TestMac): Promise<string[]> => (await mac.call('GET', '/v1/quick-replies')).json.quickReplies.map((reply: { text: string }) => reply.text)
        const own = (mac: TestMac): unknown => mac.config().settings.chat
        await book.call('PATCH', '/v1/settings', { chat: { quickReplies: BOOK, quickReplyColors: { 'ship it': 'green' }, showQuickReplies: true } })
        await office.call('PATCH', '/v1/settings', { chat: { quickReplies: MINI, quickReplyColors: { retry: 'red' } } })
        await old?.call('PATCH', '/v1/settings', { chat: { quickReplies: ['from the old one'] } })
        const before = [own(book), own(office), old && own(old)]
        const { page } = book.ctx
        await openChatSettings(page)
        const part = page.getByTestId('quick-reply-source')
        const select = page.getByLabel('Quick replies from')
        await expect(select).toBeDisabled()
        await expect.poll(async () => (await book.call('POST', '/v1/group/macs', { macs: names.slice(1) })).status, { timeout: 60_000 }).toBe(201)
        for (const mac of Object.values(macs)) await expect.poll(async () => (await mac.call('GET', '/v1/group')).json.group?.rows.length, { timeout: 60_000 }).toBe(names.length)

        await expect(select, 'with the window open all along').toBeEnabled({ timeout: 20_000 })
        await shot(book, 'own')
        await select.selectOption({ label: 'Office mini' })
        await expect(part.getByTestId('quick-reply-source-list')).toHaveText(MINI.join(' · '), { timeout: 60_000 })
        expect(await texts(book)).toEqual(MINI)
        await shot(book, 'other')

        await office.call('POST', '/v1/quick-replies', { text: 'added there' })
        await expect(part.getByTestId('quick-reply-source-list')).toContainText('added there', { timeout: 60_000 })
        expect((await book.call('DELETE', '/v1/quick-replies/retry')).json.error.code).toBe('quick_replies_from_another_mac')
        const { from } = (await book.call('GET', '/v1/quick-reply-source')).json as { from: { id: string } }
        office.unreachable(true)
        await expect.poll(async () => (await book.call('PATCH', '/v1/quick-reply-source', { from: from.id })).status).toBe(200)
        await expect(part.getByRole('status')).toContainText('Last try: ', { timeout: 60_000 })
        expect(await texts(book), 'what was read last stays in use').toEqual([...MINI, 'added there'])
        await shot(book, 'offline')
        office.unreachable(false)
        await expect(part.getByRole('status')).toHaveCount(0, { timeout: 90_000 })
        if (old) {
            await select.selectOption({ label: 'Old Mac' })
            await expect.poll(() => texts(book), { timeout: 60_000 }).toEqual(['from the old one'])
        }

        await select.selectOption('')
        await expect(page.getByTestId('quick-reply-text-0')).toHaveValue(BOOK[0])
        await expect.poll(() => texts(book)).toEqual(BOOK)
        const { macs: others } = (await office.call('GET', '/v1/quick-reply-source')).json as { macs: Array<{ id: string; name: string }> }
        expect((await office.call('PATCH', '/v1/quick-reply-source', { from: others.find(({ name }) => name === 'MacBook')!.id })).status).toBe(200)
        await expect.poll(() => texts(office), { timeout: 60_000 }).toEqual(BOOK)
        expect(own(book)).toEqual(before[0])
        expect(own(office)).toEqual({ ...(before[1] as object), quickReplies: [...MINI, 'added there'] })
        if (old) expect(own(old)).toEqual(before[2])

        expect((await book.call('DELETE', `/v1/group/macs/${(await book.call('GET', '/v1/quick-reply-source')).json.macs.find((mac: { name: string }) => mac.name === 'Office mini').id}`)).status).toBeLessThan(300)
        await expect.poll(() => texts(office), { message: 'out of the group: its own', timeout: 60_000 }).toEqual([...MINI, 'added there'])
    })
})
