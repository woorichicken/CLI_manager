import { test, expect } from '@playwright/test'
import { LIVE_SETTINGS, withLiveSettingsKept, type UserSettings } from '../../src/shared/types'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1486 — Settings › Save writes nothing it has not read, and says why it waits; a save of the whole settings leaves the live ones alone. */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Settings } from '@r/components/Settings'

const stored = { settings: { theme: 'dark', fontSize: 19, defaultShell: 'zsh', defaultEditor: 'vscode', customEditorPath: '' }, templates: [{ id: 't', name: 'Mine', icon: 'terminal', description: '', command: 'claude' }], loop: { success: true, data: { countMode: 'start', patterns: [] } } }
const pending = {}
const read = (part) => () => new Promise((resolve, reject) => { pending[part] = { answer: () => resolve(stored[part]), fail: () => reject(new Error('no answer')) } })
const saves = []
const api = {
    getSettings: read('settings'), getTemplates: read('templates'), getLoopConfig: read('loop'),
    saveSettings: async (value) => void saves.push(['settings', value]), saveTemplates: async (value) => void saves.push(['templates', value]), setLoopConfig: async (value) => void saves.push(['loop', value]),
    checkGitConfig: async () => ({ success: false }), getAppVersion: async () => '1.0.0', getLocalClaudeAccount: async () => ({ mode: 'none' })
}
const known = new Proxy(api, { get: (all, name) => all[name] ?? (name.startsWith('on') ? () => () => {} : async () => null) })
Object.assign(window, { api: known, stored, saves, answer: (part) => pending[part].answer(), fail: (part) => pending[part].fail() })
function App() {
    const [open, setOpen] = useState(true)
    return <main><button onClick={() => setOpen(true)}>Open it</button><Settings isOpen={open} onClose={() => setOpen(false)} onSave={() => {}} /></main>
}
createRoot(document.getElementById('root')!).render(<App />)
`
type Part = 'settings' | 'templates' | 'loop'
type Page = { answer: (part: Part) => void; fail: (part: Part) => void; saves: Array<[Part, any]>; stored: { settings: Partial<UserSettings> } }
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => void (await view.page.reload()))
test.afterAll(async () => view.close())

const PARTS: Part[] = ['settings', 'templates', 'loop']
const tell = (how: 'answer' | 'fail', ...parts: Part[]): Promise<void> => view.page.evaluate(([act, list]) => {
    for (const part of list) (window as unknown as Page)[act](part)
}, [how, parts] as const)
const saves = (): Promise<Page['saves']> => view.page.evaluate(() => (window as unknown as Page).saves)
const save = () => view.page.getByRole('button', { name: 'Save', exact: true })
/** A disabled button takes no click. */
const pressSave = async (): Promise<void> => {
    await save().evaluate((button: HTMLButtonElement) => button.click())
    await view.page.waitForTimeout(100)
}
const note = () => view.page.getByTestId('settings-save-note')

for (const late of PARTS) {
    test(`T1486 ${late} not read yet: Save writes nothing, then everything as it was`, async () => {
        await tell('answer', ...PARTS.filter((part) => part !== late))
        await pressSave()
        expect(await saves()).toEqual([])
        await expect(note()).toContainText('Reading your saved settings')
        await tell('answer', late)
        await expect(save()).toBeEnabled()
        await expect(note()).toHaveCount(0)
        await save().click()
        await expect.poll(async () => (await saves()).map(([part]) => part)).toEqual(PARTS)
        const [[, settings], [, templates], [, loop]] = await saves()
        expect(settings).toMatchObject({ fontSize: 19, loopDetection: { countMode: 'start' } })
        expect(templates).toMatchObject([{ id: 't', name: 'Mine' }])
        expect(loop).toMatchObject({ countMode: 'start' })
    })

    test(`T1486 ${late} could not be read: Save stays off and says so, and Read again brings it back`, async () => {
        await tell('answer', ...PARTS.filter((part) => part !== late))
        await tell('fail', late)
        await pressSave()
        expect(await saves()).toEqual([])
        await expect(note()).toContainText('could not be read')
        await view.page.getByRole('button', { name: 'Read again' }).click()
        await expect(save()).toBeDisabled()
        await tell('answer', late)
        await expect(save()).toBeEnabled()
    })
}

test('T1486 opening it saves nothing, but for spaces around the editor path', async () => {
    await view.page.evaluate(() => void delete (window as unknown as Page).stored.settings.customEditorPath)
    await tell('answer', ...PARTS)
    await expect(save()).toBeEnabled()
    expect(await saves()).toEqual([])
    await view.page.reload()
    await view.page.evaluate(() => void ((window as unknown as Page).stored.settings.customEditorPath = ' /usr/local/bin/ed '))
    await tell('answer', ...PARTS)
    await expect.poll(saves).toMatchObject([['settings', { customEditorPath: '/usr/local/bin/ed', fontSize: 19 }]])
})

test('T1486 Show Again keeps what was edited, and waits for what was not read', async () => {
    const again = view.page.getByRole('button', { name: 'Show Again' })
    await view.page.getByRole('button', { name: 'General', exact: true }).click()
    await expect(again).toBeDisabled()
    await tell('answer', ...PARTS)
    await expect(again).toBeEnabled()
    await view.page.getByPlaceholder('queues status --json').fill('my-queues')
    await again.click()
    await expect.poll(async () => (await saves()).map(([part]) => part)).toEqual(PARTS)
    expect((await saves())[0][1]).toMatchObject({ statusCommand: 'my-queues', fontSize: 19, hasCompletedOnboarding: false })
    await expect(save()).toHaveCount(0)
})

test('T1486 opened again it reads again, and an answer to the opening before does not count', async () => {
    await tell('answer', ...PARTS)
    await expect(save()).toBeEnabled()
    await view.page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await view.page.getByRole('button', { name: 'Open it' }).click()
    await expect(save()).toBeDisabled()
    await tell('answer', ...PARTS)
    await expect(save()).toBeEnabled()
})

test('T1486 a save of the whole settings keeps what main applied since', () => {
    const saved = { fontSize: 14, phone: { enabled: false }, controlApi: { enabled: false }, agentHooks: { enabled: false }, usageAlerts: { claudeThresholdPercent: 90 } } as unknown as UserSettings
    const stale = { fontSize: 16, phone: { enabled: true }, controlApi: { enabled: true }, agentHooks: { enabled: true }, usageAlerts: { claudeThresholdPercent: 50 } } as unknown as UserSettings
    expect(withLiveSettingsKept(stale, saved)).toEqual({ ...saved, fontSize: 16 })
    expect(withLiveSettingsKept(stale, { fontSize: 14 } as UserSettings), 'never switched: nothing to keep').toEqual(stale)
    expect(withLiveSettingsKept(stale, undefined)).toEqual(stale)
    expect([...LIVE_SETTINGS].sort()).toEqual(['agentHooks', 'controlApi', 'phone', 'usageAlerts'])
})
