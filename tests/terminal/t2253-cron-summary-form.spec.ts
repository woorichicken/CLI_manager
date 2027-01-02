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
const saves = window.saves = []
const reads = window.reads = []
window.api = {
    getOwnerCronChoices: async () => ({ ok: true, value: { folders: [], bots: [], loops: [] } }),
    getOwnerCron: async () => reads.shift() ?? ({ ok: true, value: { cron: there, rev: 'r' } }),
    listBots: async () => ({ bots: [], root: '' }),
    updateCron: async (id, input, seen) => {
        sent.push({ summary: input.summary })
        if (saves.length) return saves.shift()
        const saved = { ...there, ...input, ...('summary' in input ? { summary: input.summary ?? undefined } : {}) }
        return putsOverAChange(seen, there, saved) ? { success: false, changed: there } : { success: true, data: saved }
    },
    saveOwnerCron: async (mac, id, input) => {
        sent.push({ summary: input.summary, summarySeen: input.summarySeen })
        if (saves.length) return saves.shift()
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
            await expect(page.getByTestId('autocron-summary'), 'it was not changed here: theirs is shown').toHaveValue('Written there')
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
        await expect(page.getByTestId('autocron-error')).toHaveText(/or Cancel to look at it\.$/)
        await expect(page.getByTestId('autocron-error')).toContainText('summary were changed')
        await page.getByTestId('autocron-summary').fill('')
        await page.getByTestId('autocron-save').click()
        await expect.poll(() => page.title()).toBe('saved')
        expect(await page.evaluate(() => (window as unknown as { sent: unknown[] }).sent)).toEqual([{ summary: 'Mine' }, { summary: null }])
    } finally {
        await view.close()
    }
})

const STORY = { id: 'j1', name: 'Plan', mode: 'new', agent: 'claude', cwd: '/w', prompt: 'plan', schedule: '0 8 * * *', enabled: true, missed: { policy: 'once', withinMinutes: 360 }, createdAt: 1, updatedAt: 1 }
const CHANGED = { ok: false, changed: true, message: 'It was changed on Mini meanwhile.' }
const GOT = (summary: string | undefined, name = 'Plan') => ({ ok: true, value: { cron: { ...STORY, name, summary }, rev: 'r' } })
const TAKEN = GOT(undefined)
const NOT_ASKED = { ok: false, message: 'Mini did not say what it can keep. Nothing was saved.' }
const LOST = { ok: false, unknown: true, message: 'No answer came back from Mini.' }

/** What each save, and each read after a refusal, is answered with on the other Mac. */
async function answered(saves: unknown[], reads: unknown[], steps: (form: { write: (text: string, name?: string) => Promise<void>; save: () => Promise<void>; error: (text: string) => Promise<void>; shows: (text: string) => Promise<void> }) => Promise<void>, summary?: string): Promise<unknown[]> {
    const view = await openComponentPage(ENTRY)
    try {
        const { page } = view
        if (!summary) await page.evaluate(() => { location.hash = '#none' })
        await page.reload()
        await page.evaluate(([s, r]) => {
            const world = window as unknown as { saves: unknown[]; reads: unknown[] }
            world.saves.push(...s)
            world.reads.push(...r)
        }, [saves, reads])
        await steps({
            write: async (text, name) => {
                await page.getByTestId('autocron-summary').fill(text)
                if (name) await page.getByTestId('autocron-name').fill(name)
            },
            save: () => page.getByTestId('autocron-save').click(),
            error: (text) => expect(page.getByTestId('autocron-error')).toContainText(text),
            shows: (text) => expect(page.getByTestId('autocron-summary')).toHaveValue(text)
        })
        await expect.poll(() => page.title()).toBe('saved')
        return page.evaluate(() => (window as unknown as { sent: unknown[] }).sent)
    } finally {
        await view.close()
    }
}

test('T2253 refused, and the job could not be read again: emptied, theirs is still taken off', async () => {
    const sent = await answered([CHANGED, CHANGED, TAKEN], [GOT('Written there', 'Theirs'), { ok: false, message: 'Mini did not answer.' }], async ({ write, save, error }) => {
        await write('', 'Mine')
        await save()
        await error('name, summary were changed')
        await write('My own')
        await save()
        await error('It was changed on Mini meanwhile.')
        await write('')
        await save()
    })
    expect(sent).toEqual([{}, { summary: 'My own', summarySeen: 'Written there' }, { summary: null, summarySeen: 'Written there' }])
})

test('T2253 kept there and the answer lost: emptied, it is taken off', async () => {
    const sent = await answered([LOST, CHANGED, TAKEN], [GOT('My own')], async ({ write, save, error, shows }) => {
        await write('My own')
        await save()
        await error('No answer came back')
        await write('')
        await save()
        await error('its summary was changed')
        await shows('My own')
        await write('')
        await save()
    })
    expect(sent).toEqual([{ summary: 'My own', summarySeen: null }, { summary: null, summarySeen: null }, { summary: null, summarySeen: 'My own' }])
})

test('T2253 nothing was sent: theirs was on screen, and only taking it out of the field takes it off', async () => {
    for (const [last, sentLast] of [['', { summary: null, summarySeen: 'Written there' }], ['Written there', {}]] as const) {
        const sent = await answered([CHANGED, NOT_ASKED, TAKEN], [GOT('Written there', 'Theirs')], async ({ write, save, error, shows }) => {
            await write('', 'Mine')
            await save()
            await error('name, summary were changed')
            await shows('Written there')
            await write('My own')
            await save()
            await error('Nothing was saved')
            await write(last)
            await save()
        })
        expect(sent).toEqual([{}, { summary: 'My own', summarySeen: 'Written there' }, sentLast])
    }
})

test('T2253 the answer was lost: put back as it was opened, it is sent all the same', async () => {
    const sent = await answered([LOST, TAKEN], [], async ({ write, save, error }) => {
        await write('My own')
        await save()
        await error('No answer came back')
        await write('As opened')
        await save()
    }, 'As opened')
    expect(sent).toEqual([{ summary: 'My own', summarySeen: 'As opened' }, { summary: 'As opened', summarySeen: 'As opened' }])
})

test('T2253 refused, and not read again: put back as it was opened, it is sent all the same', async () => {
    const sent = await answered([CHANGED, CHANGED, TAKEN], [{ ok: false, message: 'Mini did not answer.' }, GOT('Written there')], async ({ write, save, error, shows }) => {
        await write('My own')
        await save()
        await error('It was changed on Mini meanwhile.')
        await write('As opened')
        await save()
        await error('its summary was changed')
        await shows('Written there')
        await write('As opened')
        await save()
    }, 'As opened')
    expect(sent).toEqual([{ summary: 'My own', summarySeen: 'As opened' }, { summary: 'As opened', summarySeen: 'As opened' }, { summary: 'As opened', summarySeen: 'Written there' }])
})

test('T2253 an app that cannot keep it: put back, the rest is saved without it', async () => {
    const sent = await answered([{ ok: false, message: 'Mini runs an older CLI Manager.' }, TAKEN], [], async ({ write, save, error }) => {
        await write('My own', 'Renamed')
        await save()
        await error('older CLI Manager')
        await write('As opened')
        await save()
    }, 'As opened')
    expect(sent).toEqual([{ summary: 'My own', summarySeen: 'As opened' }, {}])
})

test('T2253 a job of this Mac half written: put back as it was opened, what was kept is told of and taken back', async () => {
    const view = await openComponentPage(ENTRY)
    try {
        const { page } = view
        await page.evaluate(() => location.assign(`${location.pathname}?here`))
        await page.waitForURL((url) => url.search === '?here')
        await page.evaluate(() => (window as unknown as { saves: unknown[] }).saves.push({ success: false, error: 'ENOSPC: no space left on device' }))
        const [summary, save, error] = ['autocron-summary', 'autocron-save', 'autocron-error'].map((id) => page.getByTestId(id))
        await summary.fill('My own')
        await save.click()
        await expect(error).toContainText('ENOSPC')
        await summary.fill('As opened')
        await save.click()
        await expect(error).toContainText('summary were changed')
        await expect(summary).toHaveValue('Written there')
        await summary.fill('As opened')
        await save.click()
        await expect.poll(() => page.title()).toBe('saved')
        expect(await page.evaluate(() => (window as unknown as { sent: unknown[] }).sent)).toEqual([{ summary: 'My own' }, { summary: 'As opened' }, { summary: 'As opened' }])
    } finally {
        await view.close()
    }
})

test('T2253 put back after a save that failed, and written there meanwhile: theirs is shown, and stays', async () => {
    const sent = await answered([LOST, CHANGED, TAKEN], [GOT('Written there')], async ({ write, save, error, shows }) => {
        await write('My own')
        await save()
        await error('No answer came back')
        await write('')
        await save()
        await error('its summary was changed')
        await shows('Written there')
        await error('or Cancel to look at it. Its summary is now the one in the form.')
        await save()
    })
    expect(sent).toEqual([{ summary: 'My own', summarySeen: null }, { summary: null, summarySeen: null }, {}])
})

test('T2253 the same with a job of this Mac', async () => {
    const view = await openComponentPage(ENTRY)
    try {
        const { page } = view
        await page.evaluate(() => location.assign(`${location.pathname}?here#none`))
        await page.waitForURL((url) => url.search === '?here')
        await page.evaluate(() => (window as unknown as { saves: unknown[] }).saves.push({ success: false, error: 'name is required' }))
        const [name, summary, save, error] = ['autocron-name', 'autocron-summary', 'autocron-save', 'autocron-error'].map((id) => page.getByTestId(id))
        await summary.fill('My own')
        await name.fill('')
        await save.click()
        await expect(error).toContainText('is required')
        await name.fill('Plan')
        await summary.fill('')
        await save.click()
        await expect(error).toContainText('summary were changed')
        await expect(summary).toHaveValue('Written there')
        await expect(error).toContainText('or Cancel to look at it. Its summary is now the one in the form.')
        await save.click()
        await expect.poll(() => page.title()).toBe('saved')
        expect(await page.evaluate(() => (window as unknown as { sent: unknown[] }).sent), 'this Mac').toEqual([{ summary: 'My own' }, { summary: null }, {}])
    } finally {
        await view.close()
    }
})
