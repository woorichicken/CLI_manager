import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

const ID = 't1583-session'
const NAME = 'T1583 test session'
const OTHER_IDS = Array.from({ length: 7 }, (_, index) => `t1583-other-${index}`)
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
let app: LaunchResult | undefined
let home: string | undefined

test.afterEach(async () => {
    if (app) await closeApp(app)
    if (home) fs.rmSync(home, { recursive: true, force: true })
    app = undefined
    home = undefined
})

async function launch(tabs: boolean, overflow = false): Promise<LaunchResult> {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1583-'))
    const conversation = '00000000-0000-4000-8000-000000001583'
    const claude = path.join(home, 'claude')
    const transcript = path.join(claude, 'projects', 'test', `${conversation}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    app = await launchAppWithWorkspaces(
        [{ id: 'ws-t1583', name: 'T1583 project', path: home, sessions: [
            { id: ID, name: NAME, cliSessionId: conversation, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` },
            ...(overflow ? OTHER_IDS.map((id, index) => ({ id, name: `T1583 overflow session number ${index + 1}` })) : [])
        ] }],
        {
            settings: {
                showHomeWorkspace: false,
                showSessionTabs: tabs,
                ...(overflow ? { keyboard: { shortcuts: { renameSession: { key: 'U', code: 'u', modifiers: ['mod', 'shift'] } } } } : {})
            },
            config: overflow ? { sessionTabs: { ids: [...OTHER_IDS, ID], activeId: ID } } : undefined,
            env: { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    await resizeMainWindow(app.app, overflow ? 900 : 1200, 800)
    await activateSession(app.page, NAME)
    await waitForBufferText(app.page, ID, 'Claude Code (mock)', 15_000)
    return app
}

test('T1583 Command-R in Chat edits its tab while Starred messages is open', async () => {
    const { page } = await launch(true)
    await page.getByTestId('view-toggle-chat').click()
    await chooseSidebarView(page, 'list')
    const starred = page.getByTestId('sidebar-starred-toggle')
    await starred.click()
    await expect(starred).toHaveAttribute('aria-pressed', 'true')
    const composer = page.getByTestId('chat-composer')
    const tab = page.locator(`[data-session-tab="${ID}"]`)
    const editor = tab.locator('[data-session-tab-rename]')

    await composer.fill('Draft stays here')
    await composer.press(`${MOD}+r`)
    await expect(editor).toBeFocused({ timeout: 3000 })
    const keys = await page.context().newCDPSession(page)
    try {
        await editor.clear()
        await keys.send('Input.imeSetComposition', { text: '이름', selectionStart: 2, selectionEnd: 2 })
        await expect(editor).toHaveValue('이름')
        await page.keyboard.press('Enter')
        await expect(editor).toBeFocused()
        await keys.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
    } finally {
        await keys.detach()
    }
    await editor.fill('T1583 renamed in Chat')
    await editor.press('Enter')
    await expect(tab.locator('[data-session-tab-name]')).toHaveText('T1583 renamed in Chat')
    await expect(composer).toBeFocused()
    await expect(composer).toHaveValue('Draft stays here')
    await expect(starred).toHaveAttribute('aria-pressed', 'true')

    await composer.press(`${MOD}+b`)
    await expect(starred).toHaveCount(0)
    await composer.press(`${MOD}+r`)
    await expect(editor).toBeFocused()
    await editor.fill('Discard this name')
    await editor.press('Escape')
    await expect(tab.locator('[data-session-tab-name]')).toHaveText('T1583 renamed in Chat')
    await expect(composer).toBeFocused()
})

test('T1583 Command-R reveals the sidebar editor when session tabs are off and the sidebar is closed', async () => {
    const { page } = await launch(false)
    const row = page.locator(`[data-session-item="${ID}"]`)
    const terminal = page.locator(`[data-session-id="${ID}"] .xterm-helper-textarea`)
    await terminal.focus()
    await terminal.press(`${MOD}+b`)
    await expect(row).toHaveCount(0)
    await expect(page.locator(`[data-session-tab="${ID}"]`)).toHaveCount(0)
    await terminal.press(`${MOD}+r`)
    await expect(row.locator('input[type="text"]')).toBeFocused({ timeout: 3000 })
    await page.keyboard.press('Escape')
    await expect(row.locator('input[type="text"]')).toHaveCount(0)
    await expect(terminal).toBeFocused()

    await chooseSidebarView(page, 'folders')
    const project = page.locator('[data-workspace-item="ws-t1583"] > [aria-expanded]')
    if (await project.getAttribute('aria-expanded') === 'true') await project.click()
    await expect(project).toHaveAttribute('aria-expanded', 'false')
    await expect(row).toHaveCount(0)
    await terminal.press(`${MOD}+r`)
    await expect(row.locator('input[type="text"]')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(project).toHaveAttribute('aria-expanded', 'false')
    await expect(row).toHaveCount(0)
    await expect(terminal).toBeFocused()

    await chooseSidebarView(page, 'list')
    const starred = page.getByTestId('sidebar-starred-toggle')
    await starred.click()
    await expect(row).toHaveCount(0)
    await terminal.press(`${MOD}+r`)
    const editor = row.locator('input[type="text"]')
    await expect(editor).toBeFocused()
    await editor.fill('T1583 renamed in the sidebar')
    await editor.press('Enter')
    await expect(terminal).toBeFocused()
    await expect(starred).toHaveAttribute('aria-pressed', 'true')
    await expect(row).toHaveCount(0)
    const stored = () => {
        const data = JSON.parse(fs.readFileSync(path.join(app!.userDataDir, 'config.json'), 'utf8')) as {
            workspaces: Array<{ sessions: Array<{ id: string; name: string }> }>
        }
        return data.workspaces.flatMap(workspace => workspace.sessions).find(entry => entry.id === ID)?.name
    }
    await expect.poll(stored).toBe('T1583 renamed in the sidebar')

    await terminal.press(`${MOD}+Shift+s`)
    await page.getByTestId('sidebar-search-input').fill('renamed in the sidebar')
    const searchRow = page.getByTestId('sidebar-search-session-results').locator(`[data-session-item="${ID}"]`)
    await expect(searchRow).toBeVisible()
    await terminal.press(`${MOD}+r`)
    await expect(searchRow.locator('input[type="text"]')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(terminal).toBeFocused()
})

test('T1583 a rebound shortcut reveals a clipped active tab and leaves an open page alone', async () => {
    const { page } = await launch(true, true)
    const bar = page.getByTestId('session-tab-bar')
    const tab = bar.locator(`[data-session-tab="${ID}"]`)
    const editor = tab.locator('[data-session-tab-rename]')
    const terminal = page.locator(`[data-session-id="${ID}"] .xterm-helper-textarea`)
    const withinBar = () => tab.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        const row = element.parentElement!.getBoundingClientRect()
        return bounds.left >= row.left - 1 && bounds.right <= row.right + 1
    })

    await terminal.focus()
    await bar.evaluate((element) => { element.scrollLeft = 0 })
    await expect.poll(withinBar).toBe(false)
    await terminal.press(`${MOD}+r`)
    await expect(editor).toHaveCount(0)
    await terminal.press(`${MOD}+Shift+u`)
    await expect(editor).toBeFocused()
    await expect.poll(withinBar).toBe(true)
    await editor.press('Escape')
    await expect(terminal).toBeFocused()

    await page.keyboard.down(MOD)
    await page.keyboard.down('Shift')
    try {
        await page.keyboard.down('u')
        await expect(editor).toBeFocused()
        await editor.press('Escape')
        await expect(terminal).toBeFocused()
        await page.keyboard.down('u')
        await expect(terminal).toBeFocused()
        await expect(editor).toHaveCount(0)
    } finally {
        await page.keyboard.up('u')
        await page.keyboard.up('Shift')
        await page.keyboard.up(MOD)
    }

    await terminal.press(`${MOD}+4`)
    const board = bar.locator('[data-page-tab="app:board"]')
    await expect(board).toHaveAttribute('data-active', 'true')
    await page.keyboard.press(`${MOD}+Shift+u`)
    await expect(board).toHaveAttribute('data-active', 'true')
    await expect(page.locator('[data-session-tab-rename], [data-rename-session]')).toHaveCount(0)
})
