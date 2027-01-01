import { test, expect } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

/** T2253 — the form on another Mac's job: a summary someone wrote there meanwhile is told of, and put over only on purpose. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { CronForm } from '@r/components/LoopDashboard/AutocronPanel'
import { putsOverAChange } from '../../shared/autocron'

const opened = { id: 'j1', name: 'Plan', ...(location.hash === '#none' ? {} : { summary: 'As opened' }), mode: 'new', agent: 'claude', cwd: '/w', prompt: 'plan', schedule: '0 8 * * *', enabled: true, missed: { policy: 'once', withinMinutes: 360 }, createdAt: 1, updatedAt: 1 }
const there = { ...opened, name: 'Renamed there', summary: 'Written there' }
const here = location.search === '?here'
let told = false
const sent = window.sent = []
window.api = {
    getOwnerCronChoices: async () => ({ ok: true, value: { folders: [], bots: [], loops: [] } }),
    getOwnerCron: async () => ({ ok: true, value: { cron: there, rev: 'r' } }),
    listBots: async () => ({ bots: [], root: '' }),
    updateCron: async (id, input, seen) => {
        sent.push({ summary: input.summary })
        const saved = { ...there, ...input, ...('summary' in input ? { summary: input.summary ?? undefined } : {}) }
        return putsOverAChange(seen, there, saved) ? { success: false, changed: there } : { success: true, data: saved }
    },
    saveOwnerCron: async (mac, id, input) => {
        sent.push({ summary: input.summary, summarySeen: input.summarySeen })
        const stale = input.name !== 'Plan' && location.hash === '#none' && !told
        told = true
        return stale || ('summary' in input && input.summarySeen !== there.summary) ? { ok: false, changed: true, message: 'changed' } : { ok: true, value: { cron: { ...there, ...input }, rev: 'r' } }
    }
}
const mac = { id: 'mini', name: 'Mini' }
createRoot(document.getElementById('root')).render(<CronForm initial={opened} owner={here ? undefined : { mac, rev: 'r' }} loopProjects={[]} onCancel={() => {}} onSaved={() => { document.title = 'saved' }} />)
`

test('T2253 another summary there by now: said, then put over by a second Save', async () => {
    const view = await openComponentPage(ENTRY)
    try {
        const { page } = view
        const sent = () => page.evaluate(() => (window as unknown as { sent: unknown[] }).sent)
        await page.getByTestId('autocron-summary').fill('Mine')
        await page.getByTestId('autocron-save').click()
        await expect(page.getByTestId('autocron-error')).toHaveText('On Mini, its name, summary were changed meanwhile. Save again to put yours over it, or Cancel to look at it.')
        await expect(page.getByTestId('autocron-summary')).toHaveValue('Mine')
        await page.getByTestId('autocron-save').click()
        await expect.poll(() => page.title()).toBe('saved')
        expect(await sent()).toEqual([{ summary: 'Mine', summarySeen: 'As opened' }, { summary: 'Mine', summarySeen: 'Written there' }])

        await page.reload()
        await page.getByTestId('autocron-name').fill('Plan 2')
        await page.getByTestId('autocron-save').click()
        await expect.poll(() => page.title()).toBe('saved')
        expect(await sent(), 'an untouched summary is not sent').toEqual([{}])

        await page.evaluate(() => { location.hash = '#none' })
        await page.reload()
        await page.getByTestId('autocron-summary').fill('Mine')
        await page.getByTestId('autocron-save').click()
        await expect(page.getByTestId('autocron-error')).toContainText('summary were changed meanwhile')
        await page.getByTestId('autocron-summary').fill('')
        await page.getByTestId('autocron-save').click()
        await expect.poll(() => page.title()).toBe('saved')
        expect(await sent(), 'emptied again: theirs is taken off').toEqual([{ summary: 'Mine', summarySeen: null }, { summary: null, summarySeen: 'Written there' }])

        await page.reload()
        await page.getByTestId('autocron-summary').fill('x')
        await page.getByTestId('autocron-summary').fill('')
        await page.getByTestId('autocron-save').click()
        await expect.poll(() => page.title()).toBe('saved')
        expect(await sent(), 'typed and taken back: nothing to send').toEqual([{}])
    } finally {
        await view.close()
    }
})

for (const [where, search] of [['this Mac', '?here'], ['another Mac', '']]) {
    test(`T2253 a job of ${where}: a summary typed and taken back before the save was refused leaves theirs alone`, async () => {
        const view = await openComponentPage(ENTRY)
        try {
            const { page } = view
            await page.evaluate((to) => location.assign(`${location.pathname}${to}#none`), search)
            await page.waitForURL((url) => url.hash === '#none' && url.search === search)
            await page.reload()
            const sent = () => page.evaluate(() => (window as unknown as { sent: Array<Record<string, unknown>> }).sent.map((one) => 'summary' in one && one.summary !== undefined))
            await page.getByTestId('autocron-summary').fill('x')
            await page.getByTestId('autocron-summary').fill('')
            await page.getByTestId('autocron-name').fill('Mine')
            await page.getByTestId('autocron-save').click()
            await expect(page.getByTestId('autocron-error')).toContainText('name, summary were changed')
            await page.getByTestId('autocron-save').click()
            await expect.poll(() => page.title()).toBe('saved')
            expect(await sent(), 'their summary is not taken off').toEqual([false, false])
        } finally {
            await view.close()
        }
    })
}

test('T2253 a job of this Mac: emptied again after its own summary was refused takes theirs off', async () => {
    const view = await openComponentPage(ENTRY)
    try {
        const { page } = view
        await page.evaluate(() => location.assign(`${location.pathname}?here#none`))
        await page.waitForURL((url) => url.search === '?here')
        await page.reload()
        await page.getByTestId('autocron-summary').fill('Mine')
        await page.getByTestId('autocron-save').click()
        await expect(page.getByTestId('autocron-error')).toContainText('summary were changed')
        await page.getByTestId('autocron-summary').fill('')
        await page.getByTestId('autocron-save').click()
        await expect.poll(() => page.title()).toBe('saved')
        expect(await page.evaluate(() => (window as unknown as { sent: unknown[] }).sent)).toEqual([{ summary: 'Mine' }, { summary: null }])
    } finally {
        await view.close()
    }
})
