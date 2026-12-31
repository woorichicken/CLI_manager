import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Settings } from '@r/components/Settings'

const stored = {
    settings: { theme: 'dark', fontSize: 19, defaultShell: 'zsh', defaultEditor: 'vscode', customEditorPath: '' },
    templates: [{ id: 't', name: 'Mine', icon: 'terminal', description: '', command: 'claude' }],
    loop: { success: true, data: { countMode: 'start', patterns: [] } },
    account: { mode: 'none' },
    hooks: { hooks: [] },
    hookState: { claudeHooks: { installed: false }, claudeStatusLine: { installed: false }, codexNotify: { installed: false } },
    controlApiState: { running: false, port: null, url: null, mcpUrl: null, token: '', discoveryFile: '' }
}
const state = {
    saves: [],
    onSaveCalls: [],
    resetCount: 0,
    saveSettingsMode: 'ok',
    saveTemplatesMode: 'ok',
    saveHookMode: 'ok',
    pending: {}
}
const runSave = (part, modeKey, value) => {
    state.saves.push([part, value])
    const mode = state[modeKey]
    if (mode === 'ok') return Promise.resolve()
    if (mode === 'hold') return new Promise((resolve, reject) => { state.pending[part] = { resolve, reject } })
    return Promise.reject(new Error(mode))
}
const api = {
    getSettings: async () => stored.settings,
    getTemplates: async () => stored.templates,
    getLoopConfig: async () => stored.loop,
    saveSettings: (value) => runSave('settings', 'saveSettingsMode', value),
    saveTemplates: (value) => runSave('templates', 'saveTemplatesMode', value),
    setLoopConfig: async (value) => void state.saves.push(['loop', value]),
    checkGitConfig: async () => ({ success: false }),
    getAppVersion: async () => '1.0.0',
    getLocalClaudeAccount: async () => stored.account,
    setLocalClaudeAccount: async (account) => ({ ok: true, view: account }),
    getHookState: async () => stored.hookState,
    getControlApiState: async () => stored.controlApiState,
    agentCliStatus: async () => ({ claude: 'unknown', codex: 'unknown', agy: 'unknown', opencode: 'unknown' }),
    onboardingAiStatus: async () => ({ apiOn: false, skillPath: null }),
    getTextHooks: async () => stored.hooks,
    listBots: async () => ({ bots: [] }),
    getWorkspaces: async () => [],
    saveTextHook: async () => state.saveHookMode === 'hold' ? new Promise((resolve) => { state.pending.hook = { resolve: () => resolve({ ok: true, hook: { id: 'h1' } }), reject: () => {} } }) : state.saveHookMode === 'ok' ? { ok: true, hook: { id: 'h1' } } : { ok: false, message: 'Hook could not be saved.' }
}
const known = new Proxy(api, { get: (all, name) => all[name] ?? (name.startsWith('on') ? () => () => {} : async () => null) })
Object.assign(window, { api: known, state })

function App() {
    const [open, setOpen] = useState(true)
    return (
        <main>
            <button onClick={() => setOpen(true)}>Open it</button>
            <Settings
                isOpen={open}
                onClose={() => setOpen(false)}
                onSave={(next) => state.onSaveCalls.push(next)}
                onResetOnboarding={() => { state.resetCount += 1 }}
            />
        </main>
    )
}
createRoot(document.getElementById('root')!).render(<App />)
`

interface TestState {
    saves: Array<[string, any]>
    onSaveCalls: any[]
    resetCount: number
    saveSettingsMode: string
    saveTemplatesMode: string
    saveHookMode: string
    pending: Record<string, { resolve: () => void; reject: (err: Error) => void }>
}

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await expect(save()).toBeEnabled()
})
test.afterAll(async () => view.close())

const save = () => view.page.locator('[data-settings-dialog] > div').last().getByRole('button', { name: 'Save', exact: true })
const note = () => view.page.getByTestId('settings-save-note')
const statusInput = () => view.page.getByPlaceholder('queues status --json')
const getState = (): Promise<Pick<TestState, 'saves' | 'onSaveCalls' | 'resetCount'>> =>
    view.page.evaluate(() => {
        const s = (window as unknown as { state: TestState }).state
        return { saves: s.saves, onSaveCalls: s.onSaveCalls, resetCount: s.resetCount }
    })
const setModes = (modes: Partial<Pick<TestState, 'saveSettingsMode' | 'saveTemplatesMode' | 'saveHookMode'>>): Promise<void> =>
    view.page.evaluate((patch) => { Object.assign((window as unknown as { state: TestState }).state, patch) }, modes)

test('T2041 saveSettings rejects: shows alert note without raw error, keeps edit and window, second press saves', async () => {
    await statusInput().fill('my-queues')
    await setModes({ saveSettingsMode: 'ENOSPC: internal disk error' })
    await save().click()

    await expect(note()).toBeVisible()
    await expect(note()).toHaveAttribute('role', 'alert')
    await expect(note()).toContainText(/could not be saved/i)
    await expect(note()).not.toContainText('ENOSPC')
    await expect(note()).not.toContainText('internal disk error')
    await expect(save()).toBeEnabled()
    await expect(save()).toHaveAttribute('aria-describedby', 'settings-save-note')
    await expect(statusInput()).toHaveValue('my-queues')
    expect((await getState()).onSaveCalls).toEqual([])

    await setModes({ saveSettingsMode: 'hold' })
    await save().click()
    await expect(note()).toHaveCount(0)

    await view.page.evaluate(() => (window as unknown as { state: TestState }).state.pending.settings.resolve())
    await expect(save()).toHaveCount(0)
    const after = await getState()
    expect(after.onSaveCalls).toHaveLength(1)
    expect(after.onSaveCalls[0]).toMatchObject({ statusCommand: 'my-queues', fontSize: 19 })
})

test('T2041 saveSettings succeeds and saveTemplates rejects: says settings were saved and templates failed, second press saves', async () => {
    await statusInput().fill('partial-save')
    await setModes({ saveSettingsMode: 'ok', saveTemplatesMode: 'EACCES: /tmp/templates.json' })
    await save().click()

    await expect(note()).toBeVisible()
    await expect(note()).toHaveAttribute('role', 'alert')
    await expect(note()).toContainText(/settings were saved/i)
    await expect(note()).toContainText(/templates could not be saved/i)
    await expect(note()).not.toContainText('EACCES')
    await expect(note()).not.toContainText('/tmp/templates.json')
    await expect(save()).toBeEnabled()
    await expect(statusInput()).toHaveValue('partial-save')
    expect((await getState()).onSaveCalls).toEqual([])

    await setModes({ saveTemplatesMode: 'ok' })
    await save().click()
    await expect(save()).toHaveCount(0)
    const after = await getState()
    expect(after.saves.filter(([part]) => part === 'templates')).toHaveLength(2)
    expect(after.onSaveCalls).toHaveLength(1)
    expect(after.onSaveCalls[0]).toMatchObject({ statusCommand: 'partial-save' })
})

test('T2041 Show Again runs onResetOnboarding only after everything is saved', async () => {
    const again = view.page.getByRole('button', { name: 'Show Again' })
    await setModes({ saveTemplatesMode: 'disk full' })
    await again.click()

    await expect(note()).toBeVisible()
    await expect(note()).toHaveAttribute('role', 'alert')
    expect((await getState()).resetCount).toBe(0)

    await setModes({ saveTemplatesMode: 'ok' })
    await again.click()
    await expect(save()).toHaveCount(0)
    expect((await getState()).resetCount).toBe(1)
})

test('T2041 an edit saved while an earlier save is still running is saved too', async () => {
    await statusInput().fill('first')
    await setModes({ saveSettingsMode: 'hold' })
    await save().click()
    await setModes({ saveSettingsMode: 'ok' })
    await statusInput().fill('second')
    await save().click()

    await expect(save()).toHaveCount(0)
    await view.page.evaluate(() => (window as unknown as { state: TestState }).state.pending.settings.resolve())
    expect((await getState()).saves.filter(([part]) => part === 'settings').map(([, value]) => value.statusCommand)).toEqual(['first', 'second'])
})

test('T2041 a late failure of an earlier save says nothing once a newer one runs', async () => {
    await setModes({ saveSettingsMode: 'hold' })
    await save().click()
    await view.page.evaluate(() => { const s = (window as unknown as { state: TestState }).state; s.pending.first = s.pending.settings })
    await save().click()
    await view.page.evaluate(() => (window as unknown as { state: TestState }).state.pending.first.reject(new Error('late')))
    await expect(save()).toBeEnabled()
    await expect(note()).toHaveCount(0)

    await view.page.evaluate(() => (window as unknown as { state: TestState }).state.pending.settings.resolve())
    await expect(save()).toHaveCount(0)
})

test('T2041 a press turned away while the hook is being saved does not silence the save that runs', async () => {
    await view.page.getByTestId('settings-category-hooks').click()
    await view.page.getByTestId('text-hook-new').click()
    await view.page.getByTestId('text-hook-name').fill('My hook')
    await setModes({ saveHookMode: 'hold', saveSettingsMode: 'disk full' })
    await save().click()
    await save().click({ force: true })
    await view.page.evaluate(() => (window as unknown as { state: TestState }).state.pending.hook.resolve())
    await expect(note()).toContainText(/hook was saved/i)
    expect((await getState()).saves.map(([part]) => part)).toEqual(['settings'])
})

test('T2041 Claude account check, hook form check, and reopening without stale error still work', async () => {
    await view.page.getByTestId('settings-category-agents').click()
    await view.page.getByTestId('local-claude-account-mode').selectOption('fixed')
    await view.page.getByTestId('local-claude-account-name').fill('bad;name')
    await view.page.getByTestId('settings-category-general').click()
    await save().click()
    await expect(view.page.getByTestId('local-claude-account-error')).toContainText('Not saved')
    await expect(note()).toHaveCount(0)
    expect((await getState()).saves).toEqual([])
    await view.page.getByTestId('local-claude-account-mode').selectOption('none')

    await view.page.getByTestId('settings-category-hooks').click()
    await view.page.getByTestId('text-hook-new').click()
    await view.page.getByTestId('text-hook-name').fill('My hook')
    await setModes({ saveHookMode: 'fail' })
    await save().click()
    await expect(view.page.getByText('Hook could not be saved.')).toBeVisible()
    await expect(note()).toHaveCount(0)
    expect((await getState()).saves).toEqual([])

    await setModes({ saveHookMode: 'ok', saveSettingsMode: 'disk full' })
    await save().click()
    await expect(note()).toBeVisible()
    await expect(note()).toHaveAttribute('role', 'alert')
    await expect(note()).toContainText(/hook was saved/i)
    await expect(note()).toContainText(/settings could not be saved/i)
    await view.page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await view.page.getByRole('button', { name: 'Open it' }).click()
    await expect(save()).toBeEnabled()
    await expect(note()).toHaveCount(0)
})

test('T2041 closing Settings while it saves still hands the saved settings to the app', async () => {
    await statusInput().fill('closed-early')
    await setModes({ saveSettingsMode: 'hold' })
    await save().click()
    await view.page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(save()).toHaveCount(0)

    await view.page.evaluate(() => (window as unknown as { state: TestState }).state.pending.settings.resolve())
    await expect.poll(async () => (await getState()).onSaveCalls.map((next) => next.statusCommand)).toEqual(['closed-early'])
})
