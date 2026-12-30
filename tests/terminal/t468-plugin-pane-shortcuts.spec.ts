import { test, expect, type Frame, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { DEFAULT_SHORTCUTS } from '../../src/shared/types'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'
import { focusedFrameUrl, focusablePlugin, pluginConfig, pluginFrame, recordFrameKeys, sendKey, takeFrameKeys } from './pluginFrameKeys'

/**
 * T468 — the app's shortcuts with the keys inside a plugin's split pane (147a14f2), and what a document pane does.
 *
 *  - ⌘` (next pane) is the page's (#357 review 2); ⌘B from the pane's frame is the app's
 *  - a person's own key: viewList bound to ⌘⇧Y switches the sidebar to List from the frame; ⌘2 (no longer bound) is
 *    left to the page
 *  - ⌘T and then a bare 1 within the chord's time: the template's session opens; the digit is not the page's
 *  - a document's split pane (climanager-doc:) is measured, not changed: main hands nothing over from it (asked of the
 *    team lead — the report says whether to extend it)
 *
 * Fails on the code before this change: main lets ⌘B through to the frame (prevented false) and hands nothing over.
 */

const SESSION = '46800000-0000-4000-8000-000000000001'
const TEMPLATE = { id: 't468-template', name: 'T468 template', icon: 'terminal', description: '', command: 'echo T468-TEMPLATE-RAN' }
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const CLAUDE = 't468-claude'
const CLAUDE_ID = '00000000-0000-4000-8000-0000000c4680'

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

function sessionsInConfig(run: LaunchResult): { id: string; templateId?: string }[] {
    const config = JSON.parse(fs.readFileSync(path.join(run.userDataDir, 'config.json'), 'utf8')) as { workspaces: { sessions: { id: string; templateId?: string }[] }[] }
    return config.workspaces.flatMap((workspace) => workspace.sessions)
}

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T468_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(dir, `${name}.png`) })
}

test('T468 keys in a plugin split pane: ⌘` leaves the frame, a person\'s own key, ⌘T then a digit', async () => {
    test.setTimeout(150_000)
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't468-')))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const plugin = focusablePlugin(home)
    result = await launchAppWithWorkspaces([{ id: 'w-t468', name: 'T468 project', path: project, sessions: [{ id: SESSION, name: 'T468 shell' }] }], {
        config: pluginConfig(plugin),
        customTemplates: [TEMPLATE],
        settings: { keyboard: { shortcuts: { ...DEFAULT_SHORTCUTS, viewList: { key: 'Y', modifiers: ['mod', 'shift'], code: 'y' } } } }
    })
    const run = result
    const { app, page } = run
    await resizeMainWindow(app, 1400, 900)
    await page.locator(`[data-session-item="${SESSION}"]`).first().click()
    await page.getByTestId('plugins-header-button').click()
    await page.locator('[data-plugin-panel-open="hello-todos"]').click()
    const paneFrame = page.frameLocator('[data-plugin-pane="hello-todos"] [data-plugin-frame="hello-todos"]')
    await expect(paneFrame.locator('[data-todo="t1"]')).toHaveText('Write the release notes', { timeout: 10_000 })
    await recordFrameKeys(run)
    const focusFrame = async (): Promise<void> => {
        await paneFrame.locator('#plugin-input').click()
        await pluginFrame(page).evaluate(() => (document.getElementById('plugin-input') as HTMLInputElement).focus())
        await expect.poll(() => focusedFrameUrl(run)).toMatch(/^climanager-plugin:/)
    }

    // ---- ⌘` is the page's (#357 review 2: under a plugin tab it moved a split pane out of sight) ----
    await focusFrame()
    await shot(page, 't468-1-pane-focused')
    await sendKey(run, '`', ['meta'])
    const pane = await takeFrameKeys(run)
    expect(pane.keys.map((key) => key.prevented)).toEqual([false])
    expect(pane.sends).toEqual([])

    // ---- ⌘B from the pane's frame: the sidebar ----
    await focusFrame()
    await sendKey(run, 'b', ['meta'])
    await expect(page.getByTestId('sidebar-header')).toHaveCount(0)
    const sidebar = await takeFrameKeys(run)
    expect(sidebar.keys.map((key) => key.prevented)).toEqual([true])
    expect(sidebar.sends).toEqual(['plugin-frame-shortcut:b'])
    await focusFrame()
    await sendKey(run, 'b', ['meta'])
    await expect(page.getByTestId('sidebar-header')).toHaveCount(1)
    await takeFrameKeys(run)

    // ---- a person's own key: ⌘⇧Y is List now; ⌘2 is the page's ----
    await focusFrame()
    await sendKey(run, '2', ['meta'])
    await sendKey(run, 'Y', ['meta', 'shift'])
    await expect.poll(() => page.evaluate(() => localStorage.getItem('sidebar-view-mode'))).toBe('all')
    const own = await takeFrameKeys(run)
    expect(own.keys.map((key) => key.prevented)).toEqual([false, true])
    expect(own.sends).toEqual(['plugin-frame-shortcut:Y'])
    await shot(page, 't468-2-own-key-list')

    // ---- a bare digit with no ⌘T before it is the page's ----
    await focusFrame()
    await sendKey(run, '1')
    expect((await takeFrameKeys(run)).keys.map((key) => key.prevented)).toEqual([false])

    // ---- ⌘T then 1: the template's session; the digit is taken, not typed in the page ----
    const before = sessionsInConfig(run).length
    await focusFrame()
    await sendKey(run, 't', ['meta'])
    await sendKey(run, '1')
    await expect.poll(() => sessionsInConfig(run).length).toBe(before + 1)
    expect(sessionsInConfig(run).filter((session) => session.templateId === TEMPLATE.id)).toHaveLength(1)
    const chord = await takeFrameKeys(run)
    expect(chord.keys.map((key) => key.prevented)).toEqual([true, true])
    expect(chord.sends).toEqual(['plugin-frame-shortcut:t', 'plugin-frame-shortcut:1'])
    expect(run.pageErrors).toEqual([])
})

const chat = (page: Page) => page.locator('[data-testid="chat-view"][data-session-id]:visible')

async function docFrame(page: Page): Promise<Frame> {
    const handle = await page.locator('[data-doc-pane]').getByTestId('html-doc-frame').elementHandle({ timeout: 15_000 })
    const frame = await handle?.contentFrame()
    if (!frame) throw new Error('no document frame')
    return frame
}

test('T468 document pane (measured): main hands no app shortcut over from a climanager-doc: frame', async () => {
    test.setTimeout(180_000)
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't468d-')))
    const project = path.join(dir, 'project')
    fs.mkdirSync(project, { recursive: true })
    fs.writeFileSync(path.join(project, 'report.html'), '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Keys</title></head><body><h1 id="title">Keys</h1><ul><li>one</li></ul></body></html>\n')
    const claudeDir = path.join(dir, 'claude')
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    const ts = (n: number): string => new Date(Date.UTC(2026, 11, 12, 1, 0, n)).toISOString()
    fs.writeFileSync(
        transcript,
        [
            { type: 'user', uuid: '00000000-0000-4000-8000-000000000001', timestamp: ts(1), message: { role: 'user', content: 'Where is the report?' } },
            { type: 'assistant', uuid: '00000000-0000-4000-8000-000000000002', timestamp: ts(2), message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'It is `report.html`.' }] } }
        ]
            .map((entry) => JSON.stringify(entry))
            .join('\n') + '\n'
    )
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t468d', name: 'T468 doc', path: project, sessions: [{ id: CLAUDE, name: 'T468 Claude', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --continue --mode-row none` }] }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, ARTIFACT_DOCK_SOCKET: path.join(dir, 'no-dock.sock') } }
    )
    const run = result
    const { app, page } = run
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, CLAUDE, 'Claude Code (mock)', 20_000)
    await page.getByText('T468 Claude', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    await chat(page).getByRole('button', { name: 'report.html', exact: true }).first().click()
    await page.getByTestId('chat-file-preview').getByTestId('file-preview-side-by-side').click()
    const frame = await docFrame(page)
    const item = frame.locator('li').first()
    // A freshly loaded pane can still send pointer events to the outer iframe.
    // Check that the item receives the pointer, then click once and verify delivery.
    await expect.poll(async () => {
        await item.hover()
        return item.evaluate(el => el.matches(':hover'))
    }).toBe(true)
    await item.evaluate(el => el.addEventListener('click', () => el.setAttribute('data-clicked', 'true'), { once: true }))
    await item.click()
    await expect(item).toHaveAttribute('data-clicked', 'true')
    await expect.poll(() => focusedFrameUrl(run)).toMatch(/^climanager-doc:/)
    await recordFrameKeys(run)
    await sendKey(run, 'b', ['meta'])
    await sendKey(run, '4', ['meta'])
    const doc = await takeFrameKeys(run)
    console.log(`[T468 doc pane] ${JSON.stringify(doc)}`)
    expect(doc.keys.map((key) => key.prevented)).toEqual([false, false])
    expect(doc.sends).toEqual([])
})
