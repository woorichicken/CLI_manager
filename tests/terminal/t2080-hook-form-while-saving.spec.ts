import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2080 — a hook is being saved, which waits for the files it names: until the answer is here neither its form nor
 * Settings can be left, so a refusal still has the words it is about. The app's own window is drawn with a `window.api`
 * made here. T2080_SHOTS=<folder> saves the form while it saves.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import App from '@r/App'

document.hasFocus = () => true
const settings = { hasCompletedOnboarding: true, theme: 'dark', fontSize: 14, defaultShell: 'zsh', defaultEditor: 'vscode' }
const world = { asked: [], hooks: [], templates: [{ id: 't', name: 'Mine', icon: 'terminal', description: '', command: 'claude' }] }
const api = {
    getSettings: async () => settings,
    saveSettings: async () => {
        if (world.refuse) throw new Error('disk full')
        if (world.slow) await new Promise((resolve) => { world.written = resolve })
    },
    saveTemplates: async (templates) => { world.templates = templates },
    setLoopConfig: async () => ({ success: true }),
    getLoopConfig: async () => ({ success: true, data: { countMode: 'start', patterns: [] } }),
    getLocalClaudeAccount: async () => ({ mode: 'none' }),
    setLocalClaudeAccount: async (account) => world.accountRefused ? { ok: false } : { ok: true, view: account },
    getWorkspaces: async () => [{ id: 'w', name: 'Work', path: '/w', createdAt: 1, sessions: [] }],
    getFolders: async () => [],
    getTemplates: async () => world.templates,
    getSessionTabs: async () => ({ ids: [], activeId: null, previewIds: [] }),
    getSessionRelations: async () => [],
    getRecentSessions: async () => [],
    syncWorktreeWorkspaces: async () => ({ success: true }),
    listBots: async () => ({ bots: [] }),
    listRemoteBots: async () => [],
    listRemoteHosts: async () => [],
    getSharedWork: async () => ({ macs: [], items: [] }),
    getChecklists: async () => [],
    getInbox: async () => [],
    getRemoteSessionStates: async () => ({}),
    getHostCatalog: async () => ({ hosts: [] }),
    getResourceMacs: async () => ({ here: 'MacBook', others: [] }),
    checkGitConfig: async () => null,
    getAppVersion: async () => '1.0.0',
    getTextHooks: async () => ({ hooks: world.hooks }),
    suggestTextHookFiles: async () => [],
    saveTextHook: (id, input) => new Promise((resolve) => { world.asked.push(input); world.answer = resolve })
}
const rest = (own) => new Proxy(own, { get: (_, name) => own[name] ?? (/^on[A-Z]/.test(String(name)) ? () => () => {} : rest(() => new Promise(() => {}))) })
Object.assign(window, { api: rest(api), world })
createRoot(document.getElementById('root')).render(<App />)
`

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
const WORDS = 'Read the notes first.\n@~/Desktop/notes.md'
const REFUSED = 'The file was not opened within 10 seconds.'
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
    await view.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 800))
})
test.beforeEach(async () => {
    const { page } = view
    await page.reload()
    await expect(page.getByText('Work', { exact: true }).first()).toBeVisible()
    await page.keyboard.press(`${MOD}+,`)
    await page.getByTestId('settings-category-hooks').click()
    await page.getByTestId('text-hook-new').click()
    await page.getByTestId('text-hook-name').fill('Before asking')
    await page.getByTestId('text-hook-add-for').selectOption('all:all')
    await page.getByTestId('text-hook-text').fill(WORDS)
})
test.afterAll(async () => view.close())

const footer = (name: string) => view.page.locator('[data-settings-dialog] > div').last().getByRole('button', { name, exact: true })
const asked = (): Promise<unknown[]> => view.page.evaluate(() => (window as any).world.asked)
const answer = (result: object): Promise<void> => view.page.evaluate((value) => (window as any).world.answer(value), result)
const form = () => view.page.getByTestId('text-hook-form')

const saveHook = (): Promise<void> => view.page.getByTestId('text-hook-save').click()
/** What a person can press; one that is off takes no press. */
const press = (name: string) => async (): Promise<void> => {
    const button = name === 'Close Settings' ? view.page.getByTestId('settings-close') : name === 'Hooks' ? view.page.getByTestId('text-hook-back') : name === 'Settings’ Cancel' ? footer('Cancel') : form().getByRole('button', { name, exact: true })
    await button.click({ force: true })
}
const WAYS_OUT: Record<string, () => Promise<void>> = {
    '‹ Hooks': press('Hooks'),
    'the form’s Cancel': press('Cancel'),
    'Esc in the text': async () => {
        await view.page.getByTestId('text-hook-text').click({ force: true })
        await view.page.keyboard.press('Escape')
    },
    'Esc where the button left the keyboard': () => view.page.keyboard.press('Escape'),
    'Close Settings': press('Close Settings'),
    'Settings’ Cancel': press('Settings’ Cancel'),
    'the key that opens Settings': () => view.page.keyboard.press(`${MOD}+,`),
    'another tab and Close Settings': async () => {
        await view.page.getByTestId('settings-category-general').click({ force: true })
        await press('Close Settings')()
    },
    'another tab, found in the search': async () => {
        await view.page.keyboard.press(`${MOD}+f`)
        await view.page.keyboard.type('theme')
        await view.page.keyboard.press('Enter')
    },
    'another tab, asked for elsewhere in the window': async () => {
        await view.page.evaluate(() => void window.dispatchEvent(new CustomEvent('climanager:open-settings', { detail: 'phone' })))
        // drawn before the refusal comes
        await view.page.waitForTimeout(100)
    },
    '⌘W': () => view.page.keyboard.press(`${MOD}+w`)
}

for (const [way, leave] of Object.entries(WAYS_OUT)) {
    test(`T2080 a refused hook still has its words: ${way} while it is saved`, async () => {
        await saveHook()
        await expect.poll(async () => (await asked()).length).toBe(1)
        await leave()
        await answer({ ok: false, message: REFUSED })
        await expect(view.page.getByTestId('text-hook-problem')).toHaveText(REFUSED)
        await expect(view.page.getByTestId('text-hook-problem')).toBeVisible()
        await expect(view.page.getByTestId('text-hook-text')).toHaveValue(WORDS)
        // and then it can be left again
        await view.page.getByTestId('text-hook-text').click()
        await view.page.keyboard.press('Escape')
        await expect(form()).toHaveCount(0)
        await expect(view.page.getByTestId('text-hooks-settings')).toBeVisible()
        await view.page.getByTestId('settings-close').click()
        await expect(view.page.locator('[data-settings-dialog]')).toHaveCount(0)
    })
}

test('T2080 Settings’ own Save waits for the hook in the same way', async () => {
    await footer('Save').click()
    await expect.poll(async () => (await asked()).length).toBe(1)
    await press('Close Settings')()
    await view.page.keyboard.press('Escape')
    await answer({ ok: false, message: REFUSED })
    await expect(view.page.getByTestId('text-hook-problem')).toHaveText(REFUSED)
    await expect(view.page.getByTestId('text-hook-text')).toHaveValue(WORDS)
    await footer('Save').click()
    await answer({ ok: true, id: 'h' })
    await expect(view.page.locator('[data-settings-dialog]')).toHaveCount(0)
})

test('T2080 Settings’ own Save, pressed on another tab: what is on that tab is not changed under it', async () => {
    const { page } = view
    const remove = page.locator('[data-settings-dialog]').getByRole('button', { name: 'Delete', exact: true })
    await page.getByTestId('settings-category-templates').click()
    await expect(remove).toBeVisible()
    await footer('Save').click()
    await expect.poll(async () => (await asked()).length).toBe(1)
    const shown = await remove.isVisible()
    if (shown) await remove.click()
    if (process.env.T2080_SHOTS) {
        await page.waitForTimeout(700)
        await page.screenshot({ path: `${process.env.T2080_SHOTS}/hook-form-saving-list-off.png` })
    }
    const isSaving = await page.getByTestId('text-hook-save').isVisible()
    await answer({ ok: true, id: 'h' })
    await expect(page.locator('[data-settings-dialog]')).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).world.templates.length), 'as it was last on the screen').toBe(shown ? 0 : 1)
    expect(isSaving, 'the form says that it saves').toBe(true)
})

const SAVES_BEGUN_BEFORE: Record<string, () => Promise<void>> = {
    'Save': () => footer('Save').click(),
    'Show Again, which plays the intro': async () => {
        await view.page.getByTestId('settings-category-general').click()
        await view.page.getByRole('button', { name: 'Show Again' }).click()
    },
    'Save, with a Claude account that is refused': async () => {
        const { page } = view
        await page.evaluate(() => { (window as any).world.accountRefused = true })
        await page.getByTestId('settings-category-agents').click()
        await page.getByTestId('local-claude-account-mode').selectOption('fixed')
        await page.getByTestId('local-claude-account-name').fill('work')
        await footer('Save').click()
    }
}
for (const [which, begin] of Object.entries(SAVES_BEGUN_BEFORE)) {
    test(`T2080 a save of Settings that ends while a hook is saved opens and closes nothing: ${which}`, async () => {
        const { page } = view
        await page.getByTestId('text-hook-back').click()
        await page.evaluate(() => { (window as any).world.slow = true })
        await begin()
        await page.getByTestId('settings-category-hooks').click()
        await page.getByTestId('text-hook-new').click()
        await page.getByTestId('text-hook-add-for').selectOption('all:all')
        await page.getByTestId('text-hook-text').fill(WORDS)
        await page.getByTestId('text-hook-name').fill('Later')
        await page.getByTestId('text-hook-name').press('Enter')
        await expect.poll(async () => (await asked()).length).toBe(1)
        await page.evaluate(() => { const { world } = window as any; world.slow = false; world.written() })
        await page.waitForTimeout(200)
        await expect(page.locator('[data-intro-film]')).toHaveCount(0)
        if (which.includes('refused')) await expect(page.getByTestId('settings-save-note')).toHaveText(/Claude account could not be saved/)
        await answer({ ok: false, message: REFUSED })
        await expect(page.getByTestId('text-hook-problem')).toHaveText(REFUSED)
        await expect(page.getByTestId('text-hook-problem')).toBeVisible()
        await expect(page.getByTestId('text-hook-text')).toHaveValue(WORDS)
        await expect(page.getByTestId('text-hook-name')).toBeFocused()
    })
}

test('T2080 the foot of Settings says that the Claude account was refused only while that is so', async () => {
    const { page } = view
    const note = page.getByTestId('settings-save-note')
    await page.getByTestId('text-hook-back').click()
    await SAVES_BEGUN_BEFORE['Save, with a Claude account that is refused']()
    await expect(page.getByTestId('local-claude-account-error')).toBeVisible()
    await expect(note, 'Agents says it itself').toHaveCount(0)
    await page.getByTestId('settings-category-general').click()
    await expect(note).toHaveText('The Claude account could not be saved. See Agents.')

    await page.evaluate(() => { (window as any).world.accountRefused = false })
    await page.getByTestId('settings-category-agents').click()
    await page.getByTestId('local-claude-account-name').press('Enter')
    await expect(page.getByTestId('local-claude-account-error')).toHaveCount(0)
    await page.getByTestId('settings-category-general').click()
    await expect(note).toHaveCount(0)
})

test('T2080 the other tabs are back once a hook is saved, on the tab it was saved from when the rest is refused', async () => {
    const { page } = view
    await page.evaluate(() => { (window as any).world.refuse = true })
    await page.getByTestId('settings-category-templates').click()
    await footer('Save').click()
    await expect.poll(async () => (await asked()).length).toBe(1)
    await answer({ ok: true, id: 'h' })
    await expect(page.getByTestId('settings-save-note')).toBeVisible()
    await expect(page.locator('[data-settings-dialog]').getByRole('button', { name: 'Delete', exact: true })).toBeVisible()
    await page.getByTestId('settings-category-hooks').click()
    await expect(page.getByTestId('text-hooks-settings')).toBeVisible()
})

test('T2080 while a hook is saved nothing more is written in it, and it is saved once', async () => {
    const { page } = view
    const text = page.getByTestId('text-hook-text')
    await page.getByTestId('text-hook-name').press('Enter')
    await expect.poll(async () => (await asked()).length).toBe(1)
    if (process.env.T2080_SHOTS) await page.screenshot({ path: `${process.env.T2080_SHOTS}/hook-form-saving.png` })
    await expect(page.getByTestId('text-hook-save')).toHaveText('Saving…')
    await text.click({ force: true })
    await page.keyboard.type('lost?')
    await page.getByTestId('text-hook-save').click({ force: true })
    await footer('Save').click({ force: true })
    await page.keyboard.press('Enter')
    await expect(text).toHaveValue(WORDS)
    expect(await asked()).toHaveLength(1)
    await answer({ ok: true, id: 'h' })
    await expect(form()).toHaveCount(0)
    await expect(page.getByTestId('text-hooks-settings')).toBeVisible()
    expect(await asked()).toHaveLength(1)
})

test('T2080 after a refusal the keyboard is where it was', async () => {
    await view.page.getByTestId('text-hook-name').press('Enter')
    await expect.poll(async () => (await asked()).length).toBe(1)
    await answer({ ok: false, message: REFUSED })
    await expect(view.page.getByTestId('text-hook-problem')).toBeVisible()
    await expect(view.page.getByTestId('text-hook-name')).toBeFocused()
})
