import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2030 — Settings › Chat «Quick replies from» (decision 0042) in the real Settings window, main made up: what is shown and
 * asked, that Save never carries another Mac's list, and that nothing sticks out from 350 to 1280. `T2030_SHOTS=<folder>`.
 */

const shots = process.env.T2030_SHOTS
const WIDTHS = [350, 450, 900, 1280]
const MACS = [{ id: 'm', name: 'Office mini' }, { id: 'a', name: 'Attic Mac with quite a long name of its own' }]

const ENTRY = `
import { createRoot } from 'react-dom/client'
import '@r/design/tokens.css'
import { Settings } from '@r/components/Settings'
const listeners = new Set()
const settings = { fontSize: 19, theme: 'dark', defaultShell: 'zsh', defaultEditor: 'vscode', chat: { showQuickReplies: true, quickReplies: ['continue', 'run the tests'], quickReplyColors: { continue: 'green' } } }
window.source = { from: null, macs: [], list: null, problem: null }
window.saves = []
window.calls = []
window.push = (next) => { window.source = { ...window.source, ...next }; listeners.forEach((tell) => tell()) }
window.api = new Proxy({
    getSettings: async () => structuredClone(settings),
    saveSettings: async (saved) => { window.saves.push(saved.chat); return true },
    getTemplates: async () => [], saveTemplates: async () => true,
    getLoopConfig: async () => ({ success: true, data: {} }), setLoopConfig: async () => true,
    getQuickReplySource: async () => window.source,
    onQuickReplySourceChanged: (tell) => { listeners.add(tell); return () => listeners.delete(tell) },
    chooseQuickReplySource: async (id) => { window.calls.push(['choose', id]); if (window.refuses) throw new Error('no'); window.push({ from: window.source.macs.find((mac) => mac.id === id) ?? null, list: null, problem: null }) },
}, { get: (api, name) => api[name] ?? (String(name).startsWith('on') ? () => () => {} : async () => null) })
createRoot(document.getElementById('root')).render(<Settings isOpen initialCategory="chat" onClose={() => {}} onSave={() => {}} />)
`

let shown: ComponentPage
let page: Page
let part: Locator
let select: Locator
test.beforeEach(async () => {
    shown = await openComponentPage(ENTRY, { appStyles: true })
    page = shown.page
    part = page.getByTestId('quick-reply-source')
    select = page.getByLabel('Quick replies from')
    await expect(page.getByTestId('quick-reply-text-1')).toHaveValue('run the tests')
})
test.afterEach(() => shown.close())

const push = (next: Record<string, unknown>): Promise<void> => page.evaluate((state) => (window as any).push(state), next)
const seen = <T>(name: string): Promise<T> => page.evaluate((key) => (window as any)[key], name)

/** At every width all of the part is inside the window and its card, and no word but one in a field is cut. */
async function fits(name: string): Promise<void> {
    for (const width of WIDTHS) {
        await shown.app.evaluate(({ BrowserWindow }, size) => { const win = BrowserWindow.getAllWindows()[0]; win.setMinimumSize(200, 200); win.setContentSize(size, 800) }, width)
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
        const out = await part.evaluate((el) => {
            const card = el.parentElement!.getBoundingClientRect()
            return Array.from(el.querySelectorAll('*')).filter((node) => {
                const box = node.getBoundingClientRect()
                return node.tagName !== 'OPTION' && box.width > 0 && (box.right > Math.min(card.right, innerWidth) + 0.5 || box.left < card.left || (node.tagName !== 'SELECT' && node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1))
            }).map((node) => `${node.tagName} ${node.textContent!.slice(0, 40)}`)
        })
        expect(out, `${name} at ${width}`).toEqual([])
        if (!shots) continue
        fs.mkdirSync(shots, { recursive: true })
        await part.evaluate((el) => el.scrollIntoView({ block: 'end' }))
        await page.screenshot({ path: path.join(shots, `${name}-${width}.png`) })
    }
}

test('no other Mac: nothing to choose, and where to add one', async () => {
    await expect(select).toBeDisabled()
    await expect(part).toContainText('Settings › Remote hosts › My Macs')
    await expect(part.getByRole('button')).toHaveCount(0)
    await fits('none')
})

test('another Mac\'s list is shown and not edited; this Mac\'s own is back as it was', async () => {
    await push({ macs: MACS })
    await expect(select.locator('option')).toHaveText(['This Mac', ...MACS.map((mac) => mac.name)])
    await expect(part.getByRole('button'), 'nothing here changes another Mac').toHaveCount(0)
    await fits('own')
    await select.selectOption('a')
    expect(await seen('calls')).toEqual([['choose', 'a']])
    await expect(part).toContainText('Until its list is here, this Mac\'s own is used.')
    await expect(page.getByTestId('quick-reply-editor')).toHaveCount(0)
    await push({ list: { quickReplies: ['ship it', 'a long reply that asks for the whole suite to be run on the other Mac', 'x'.repeat(120)], quickReplyColors: {} } })
    await expect(part.getByTestId('quick-reply-source-list')).toContainText('ship it · a long reply')
    await expect(part).toContainText(`To change them, open Settings › Chat on ${MACS[1].name}.`)
    await fits('other')
    await push({ problem: `Last try: ${MACS[1].name} did not answer.` })
    await expect(part.getByRole('status')).toContainText('Last try')
    await fits('offline')

    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(async () => (await seen<unknown[]>('saves')).length).toBe(1)
    expect((await seen<unknown[]>('saves'))[0], 'Save carries this Mac\'s own').toMatchObject({ quickReplies: ['continue', 'run the tests'], quickReplyColors: { continue: 'green' } })
    await select.selectOption('')
    expect((await seen<unknown[]>('calls')).at(-1)).toEqual(['choose', null])
    await expect(page.getByTestId('quick-reply-text-1')).toHaveValue('run the tests')
})

test('two Macs of one name can be told apart; a refusal and what is not saved are said, with This Mac too', async () => {
    await push({ macs: [...MACS, { id: 'c0ffee00-1111', name: 'Office mini' }], problem: 'This could not be saved, so it lasts only until the app quits.' })
    await expect(select.locator('option')).toHaveText(['This Mac', 'Office mini (m)', MACS[1].name, 'Office mini (c0ffee00)'])
    const macs = [['c0ffee00-1', 'Desk'], ['c0ffee00-2', 'Desk'], ['beef0000-1', 'Desk'], ['feed0000-1', 'This Mac'], ['dead0000-1', 'Desk (beef0000)']].map(([id, name]) => ({ id, name }))
    await push({ macs })
    if (shots) {
        await shown.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800))
        await select.evaluate((el: HTMLSelectElement) => { el.size = 6; el.style.height = 'auto'; el.scrollIntoView({ block: 'center' }) })
        await page.screenshot({ path: path.join(shots, 'names-1280.png') })
        await select.evaluate((el: HTMLSelectElement) => { el.size = 0; el.style.height = '' })
    }
    await expect(select.locator('option')).toHaveText(['This Mac', 'Desk (c0ffee00-1)', 'Desk (c0ffee00-2)', 'Desk (beef0000-1)', 'This Mac (feed0000)', 'Desk (beef0000) (dead0000)'])
    await push({ macs: [['11111111-1', 'Cafe\u0301'], ['22222222-1', 'Caf\u00e9'], ['33333333-1', 'This  Mac'], ['44444444-1', 'Desk  East'], ['55555555-1', ' Desk East'], ['66666666-1', 'Lab  1']].map(([id, name]) => ({ id, name })) })
    expect(await select.locator('option').evaluateAll((all) => all.map((one) => one.textContent)), 'names that read the same')
        .toEqual(['This Mac', 'Caf\u00e9 (11111111)', 'Caf\u00e9 (22222222)', 'This Mac (33333333)', 'Desk East (44444444)', 'Desk East (55555555)', 'Lab 1'])
    await push({ macs: [...MACS, { id: 'c0ffee00-1111', name: 'Office mini' }] })
    await expect(part.getByRole('status')).toContainText('could not be saved')
    await page.evaluate(() => { (window as any).refuses = true })
    await select.selectOption('c0ffee00-1111')
    expect(await seen('calls')).toEqual([['choose', 'c0ffee00-1111']])
    await expect(part.getByRole('alert')).toHaveText('That did not go through. Try again.')
    await expect(select).toHaveValue('')
    await fits('twins')
})
