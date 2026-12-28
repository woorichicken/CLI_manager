import { test, expect, type Locator } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import { FACE_SVG } from './fixtures/bot-pictures'
import { BOT_PICTURE_SOURCE_MAX_BYTES } from '../../src/shared/bots'

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { BotsPage } from '@r/components/Bots/BotsPage'

const bot = name => ({ name, displayName: 'Review team', home: '/bots/' + name, sessionId: null, openItems: 0, needsYou: 0, memory: null })
const calls = []
const pictures = new Map()
window.connected = false
const api = {
    listBots: async () => ({ root: '/bots', bots: ['scout', 'writer'].map(name => ({
        ...bot(name), picture: pictures.has(name) ? 'v1' : undefined
    })) }),
    botPicture: async (_, name) => pictures.get(name),
    botDetails: async () => ({ ok: false, message: 'Not read here.' }),
    listRemoteBots: async () => [{ hostId: 'h', hostName: 'Mini', host: 'mini', problem: window.connected ? undefined : 'Not connected', bots: [bot('scout')] }],
    remoteBotDetails: async () => ({ memory: null, details: null, crons: [], webhooks: null, problems: {}, readAt: 1 }),
    listRemoteBotItems: async () => ({ items: [], problem: null }),
    getBotWebhooks: async () => ({ enabled: false, port: 0, running: false, hooks: [] }),
    listCrons: async () => ({ success: true, data: { crons: [] } }),
    getSharedWork: async () => ({ macs: [], items: [] }),
    getChecklists: async () => [],
    getRemoteSessionStates: async () => ({}),
    getHostCatalog: async () => ({ hosts: [] }),
    saveRemoteBotProfile: (id, name, change) => api.saveBotProfile(name, change),
    saveBotProfile: (name, change) => new Promise((resolve, reject) => {
        calls.push({ name, change })
        window.fail = message => reject(new Error(message))
        window.finish = message => {
            if (!message && change.picture !== undefined) {
                if (change.picture === null) pictures.delete(name)
                else pictures.set(name, change.picture)
            }
            resolve(message ? { ok: false, message } : { ok: true })
        }
    })
}
window.calls = calls
window.api = new Proxy(api, { get: (all, name) => all[name] ?? (name.startsWith('on') ? () => () => {} : async () => null) })
createRoot(document.getElementById('root')).render(<BotsPage active workspaces={[]} onShowSession={() => {}} onBack={() => {}} />)
`

type Probe = Window & {
    calls: unknown[]
    connected: boolean
    finish(message?: string): void
    fail(message: string): void
}
const picture = { name: 'face.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(FACE_SVG.content) }
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5000)
})
test.afterAll(async () => view?.close())
test.beforeEach(async () => {
    await view.page.reload()
    await expect(view.page.locator('[data-bot-detail="scout"]')).toBeVisible()
})

const choose = () => view.page.getByRole('button', { name: 'Choose a picture', exact: true })
const calls = () => view.page.evaluate(() => (window as unknown as Probe).calls)
const finish = (message?: string) => view.page.evaluate(text => (window as unknown as Probe).finish(text), message)

async function openPicker(button: Locator, key?: string) {
    const [picker] = await Promise.all([
        view.page.waitForEvent('filechooser'),
        key ? button.press(key) : button.click()
    ])
    await expect(view.page.locator('[data-bot-profile-form]')).toHaveCount(0)
    return picker
}

test('T1908 hover and keyboard focus reveal the plus, and cancel leaves the bot alone', async () => {
    const { page } = view
    const button = choose()
    const plus = button.locator('[data-bot-picture-overlay]')
    const badge = button.locator('[data-bot-picture-badge]')
    await expect(button).toBeVisible()
    await expect(plus).toBeHidden()
    await expect(badge).toBeVisible()
    await button.hover()
    await expect(plus).toBeVisible()
    await expect(badge).toBeHidden()
    await expect(plus.locator('svg.lucide-plus')).toBeVisible()
    expect(await plus.boundingBox()).toEqual(await button.boundingBox())
    await page.mouse.move(0, 0)
    await expect(plus).toBeHidden()
    await expect(badge).toBeVisible()
    await page.locator('[data-bot-edit="profile"]').focus()
    await page.keyboard.press('Shift+Tab')
    await expect(button).toBeFocused()
    await expect(plus).toBeVisible()
    await expect(badge).toBeHidden()
    await (await openPicker(button, 'Enter')).setFiles([])
    expect(await calls()).toEqual([])
    await expect(page.getByRole('alert')).toHaveCount(0)
    await (await openPicker(button, 'Space')).setFiles(picture)
    await expect.poll(calls).toEqual([{ name: 'scout', change: { picture: expect.stringMatching(/^data:image\/png;base64,/) } }])
    await expect(button).toBeDisabled()
    await expect(plus).toBeHidden()
    await expect(badge).toHaveCount(0)
    await expect(page.locator('[data-bot-edit="profile"]')).toBeDisabled()
    await finish()
    await expect(button).toBeEnabled()
    await expect(button).toBeFocused()
    await expect(page.locator('[data-bot-profile-form]')).toHaveCount(0)
})

test('T1908 the small plus opens the same picker, disappears with a picture and returns after Remove', async () => {
    const { page } = view
    const button = choose()
    const badge = button.locator('[data-bot-picture-badge]')
    const face = button.locator('[data-bot-face="scout"]')
    await page.mouse.move(0, 0)
    await expect(badge).toHaveAttribute('aria-hidden', 'true')
    await expect(badge.locator('svg.lucide-plus')).toBeVisible()
    const box = (await badge.boundingBox())!
    const slot = (await button.boundingBox())!
    expect(box.width).toBe(16)
    expect(box.height).toBe(16)
    expect(box.x).toBeGreaterThan(slot.x + slot.width / 2)
    expect(box.y).toBeGreaterThan(slot.y + slot.height / 2)
    expect(box.x + box.width).toBeLessThan((await page.locator('[data-bot-detail-name]').boundingBox())!.x)
    const [picker] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 5000 }),
        page.mouse.click(box.x + 12, box.y + 12)
    ])
    await picker.setFiles(picture)
    await expect.poll(calls).toHaveLength(1)
    await finish()
    await page.mouse.move(0, 0)
    await expect(face).toBeVisible()
    await expect(badge).toHaveCount(0)
    await button.hover()
    await expect(button.locator('[data-bot-picture-overlay]')).toBeVisible()
    await page.locator('[data-bot-edit="profile"]').click()
    await page.locator('[data-bot-picture-remove]').click()
    await expect(badge).toHaveCount(0)
    await page.locator('[data-bot-profile-save]').click()
    await expect.poll(calls).toHaveLength(2)
    expect((await calls())[1]).toEqual({ name: 'scout', change: { picture: null } })
    await finish()
    await expect(face).toHaveCount(0)
    await expect(badge).toBeVisible()
    await page.locator('[data-bot-edit="profile"]').click()
    await expect(badge).toHaveCount(0)
})

test('T1908 click picks directly, reports refusals and retries the same file without a name', async () => {
    const { page } = view
    const button = choose()
    const alert = page.getByRole('alert')
    await (await openPicker(button)).setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
    await expect(alert).toHaveText('Choose a PNG, JPEG, WebP, GIF or SVG picture.')
    await (await openPicker(button)).setFiles({ ...picture, buffer: Buffer.alloc(BOT_PICTURE_SOURCE_MAX_BYTES + 1) })
    await expect(alert).toHaveText('This file is too big (11 MB). Use one under 10 MB.')
    expect(await calls()).toEqual([])
    await (await openPicker(button)).setFiles(picture)
    await expect.poll(calls).toHaveLength(1)
    await finish('Could not save on this Mac.')
    await expect(alert).toHaveText('Could not save on this Mac.')
    await expect(button).toBeFocused()
    await expect(page.locator('[data-bot-picture-input]')).toHaveValue('')
    await (await openPicker(button)).setFiles(picture)
    await expect.poll(calls).toHaveLength(2)
    await expect(alert).toHaveCount(0)
    const wake = page.locator('[data-bot-wake-input]')
    await wake.click()
    await finish()
    await expect(button).toBeEnabled()
    await expect(wake).toBeFocused()
    await expect(alert).toHaveCount(0)
})

test('T1908 a late refusal stays off another bot, and an offline Mac explains the disabled picker', async () => {
    const { page } = view
    await (await openPicker(choose())).setFiles(picture)
    await expect.poll(calls).toHaveLength(1)
    await page.locator('[data-bots-page-row="writer"]').click()
    await expect(page.locator('[data-bot-detail="writer"]')).toBeVisible()
    await finish('Scout is unavailable.')
    await expect(choose()).toBeEnabled()
    await expect(choose()).not.toBeFocused()
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.locator('[data-bots-page-row="h/scout"]').click()
    await expect(choose()).toBeDisabled()
    await expect(choose()).toHaveAttribute('title', /Mini: .+/)
    await expect(choose().locator('[data-bot-picture-badge]')).toHaveCount(0)
    await choose().hover()
    await expect(choose().locator('[data-bot-picture-overlay]')).toBeHidden()
    await expect(page.getByText('Scout is unavailable.')).toHaveCount(0)
    await expect.poll(calls).toHaveLength(1)
})

test('T1908 clicking outside the picker during a save leaves focus where the user put it', async () => {
    const { page } = view
    await (await openPicker(choose(), 'Enter')).setFiles(picture)
    await expect(choose()).toBeDisabled()
    await expect.poll(calls).toHaveLength(1)
    await page.locator('[data-bot-detail-name]').click()
    await finish('Could not save the picture.')
    await expect(page.getByRole('alert')).toHaveText('Could not save the picture.')
    await expect(choose()).not.toBeFocused()
})

test('T1908 a Mac disconnecting while the picker is open explains why the picture was not saved', async () => {
    const { page } = view
    const connect = (connected: boolean) => page.evaluate(value => {
        const probe = window as unknown as Probe
        probe.connected = value
        window.dispatchEvent(new Event('focus'))
    }, connected)
    await connect(true)
    await page.locator('[data-bots-page-row="h/scout"]').click()
    const button = choose()
    const picker = await openPicker(button)
    await connect(false)
    await expect(button).toBeDisabled()
    await expect(button).toHaveAttribute('title', /Mini: .+/)
    const reason = await button.getAttribute('title')
    await picker.setFiles(picture)
    await expect(page.getByRole('alert')).toHaveText(reason!)
    expect(await calls()).toEqual([])
})

test('T1908 a thrown save error is shown and the next pick clears it before the save answers', async () => {
    const { page } = view
    const alert = page.getByRole('alert')
    await (await openPicker(choose())).setFiles(picture)
    await expect.poll(calls).toHaveLength(1)
    await page.evaluate(() => (window as unknown as Probe).fail('The picture could not be written.'))
    await expect(alert).toHaveText('The picture could not be written.')
    await expect(choose()).toBeEnabled()
    await (await openPicker(choose())).setFiles(picture)
    await expect.poll(calls).toHaveLength(2)
    await expect(alert).toHaveCount(0)
    await finish()
    await expect(choose()).toBeEnabled()
})

test('T1908 only a slow direct save shows Saving after 300 ms, until it finishes', async () => {
    const { page } = view
    const status = page.getByRole('status').filter({ hasText: 'Saving…' })
    const now = Date.now()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now + 1000)
    try {
        for (const slow of [false, true]) {
            await (await openPicker(choose(), 'Space')).setFiles(picture)
            await expect.poll(calls).toHaveLength(slow ? 2 : 1)
            await page.clock.runFor(299)
            await expect(status).toHaveCount(0)
            if (slow) {
                await page.clock.runFor(1)
                await expect(status).toBeVisible()
            }
            await finish()
            await expect(choose()).toBeEnabled()
            await expect(status).toHaveCount(0)
            await page.clock.runFor(300)
            await expect(status).toHaveCount(0)
        }
    } finally {
        await page.clock.resume()
    }
})
