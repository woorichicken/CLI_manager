import { expect, test, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DOC_ZOOM_STEPS } from '../../src/renderer/src/utils/docZoom'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

const session = 't1790-agent'
const conversation = '00000000-0000-4000-8000-000000001790'
const mock = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const link = (page: Page, name = 'report.html') => page.getByTestId('chat-view').getByRole('button', { name, exact: true }).first()
const frame = (scope: Locator) => scope.getByTestId('html-doc-frame')
const controls = (scope: Locator) => scope.getByRole('group', { name: 'Document zoom' })
const minus = (scope: Locator) => controls(scope).getByRole('button', { name: /^Zoom out/ })
const plus = (scope: Locator) => controls(scope).getByRole('button', { name: /^Zoom in/ })
const percent = (scope: Locator) => controls(scope).getByRole('button', { name: /^Reset zoom/ })
let result: LaunchResult

test.beforeEach(async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zoom-')))
    const project = path.join(home, 'Walks')
    const claude = path.join(home, 'claude')
    const transcript = path.join(claude, 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'), conversation + '.jsonl')
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.mkdirSync(project)
    fs.writeFileSync(path.join(project, 'report.html'), '<!doctype html><h1>Winter walk</h1><textarea></textarea>')
    fs.writeFileSync(path.join(project, 'notes.md'), '# Notes')
    fs.writeFileSync(path.join(project, 'pic.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'))
    const answer = 'Read `report.html`, `notes.md` and `pic.png`.'
    fs.writeFileSync(transcript, [
        { type: 'user', uuid: 'question', message: { role: 'user', content: 'Where is the report?' } },
        { type: 'assistant', uuid: 'answer', message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] } }
    ].map((row, i) => JSON.stringify({ ...row, timestamp: new Date(1798000000000 + i * 1000).toISOString() })).join('\n') + '\n')
    result = await launchAppWithWorkspaces(
        [{ id: 'forest', name: 'Forest', path: project, sessions: [{ id: session, name: 'Winter walk', cliSessionId: conversation, cliToolName: 'claude', cliCommand: `node ${mock} --transcript ${transcript} --continue --mode-row none` }] }],
        { settings: { showHomeWorkspace: false }, env: { CLIMANAGER_HOME: path.join(home, 'app'), CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'codex'), ARTIFACT_DOCK_SOCKET: path.join(home, 'none.sock') } }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, session, 'Claude Code (mock)', 20_000)
    await page.locator(`[data-session-item="${session}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    await link(page).click()
})

test.afterEach(async () => {
    if (result) await closeApp(result)
})

async function key(code: string) {
    await result.app.evaluate(({ BrowserWindow }, keyCode) => {
        const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))!
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: ['meta'] })
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: ['meta'] })
    }, code)
}

async function expectZoom(scope: Locator, level: number) {
    await expect(frame(scope)).toHaveAttribute('data-zoom', String(level))
    await expect(percent(scope)).toHaveText(Math.round(level * 100) + '%')
    expect(await frame(scope).evaluate(el => el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth)).toBeCloseTo(level, 2)
}

test('T1790 Chat link → immediate native zoom keys → Escape returns to the link', async () => {
    const { page } = result
    const preview = page.getByTestId('chat-file-preview')
    await key('=')
    await expectZoom(preview, 1.1)
    await key('-')
    await expectZoom(preview, 1)
    await key('-')
    await expectZoom(preview, 0.9)
    await key('0')
    await expectZoom(preview, 1)
    await expect(page.getByTestId('chat-zoom-badge')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    await expect(link(page)).toBeFocused()
    await key('=')
    await expect(page.getByTestId('chat-zoom-badge')).toHaveText('110%')
})

test('T1791 header shows shortcuts, follows every step and stops at both ends', async () => {
    const preview = result.page.getByTestId('chat-file-preview')
    await expectZoom(preview, 1)
    for (const [button, title] of [[minus(preview), 'Zoom out (⌘-)'], [percent(preview), 'Reset zoom (⌘0)'], [plus(preview), 'Zoom in (⌘+)']] as const) {
        await expect(button).toHaveAttribute('title', title)
        await expect(button).toHaveAccessibleName(title)
    }
    for (const level of DOC_ZOOM_STEPS.filter(z => z > 1)) {
        await plus(preview).click()
        await expectZoom(preview, level)
    }
    await expect(plus(preview)).toBeDisabled()
    await key('-')
    await expectZoom(preview, 2.5)
    await plus(preview).focus()
    await key('=')
    await expectZoom(preview, 3)
    await key('-')
    await expectZoom(preview, 2.5)
    await percent(preview).click()
    await expectZoom(preview, 1)
    for (const level of DOC_ZOOM_STEPS.filter(z => z < 1).reverse()) {
        await minus(preview).click()
        await expectZoom(preview, level)
    }
    await expect(minus(preview)).toBeDisabled()
    await expect(percent(preview)).toBeFocused()
    await percent(preview).press('Space')
    await expectZoom(preview, 1)
    await plus(preview).press('Enter')
    await expectZoom(preview, 1.1)
    const edge = (await preview.getByTestId('file-preview-resize-e').boundingBox())!
    const { mouse } = result.page
    await mouse.move(edge.x + edge.width / 2, edge.y + 8)
    await mouse.down()
    await mouse.move(650, edge.y + 8, { steps: 5 })
    await mouse.up()
    const header = preview.locator('.file-preview-header')
    await expect.poll(() => header.evaluate(el => el.clientWidth)).toBe(418)
    expect(await header.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await percent(preview).click()
    await expectZoom(preview, 1)
    await preview.getByTitle('Close (Esc or Space)').click()
    await expect(preview).toHaveCount(0)
})

test('T1792 split header fits 293px, restores one row at 1200 and targets only its own frame', async () => {
    const { app, page } = result
    const preview = page.getByTestId('chat-file-preview')
    await preview.getByTestId('file-preview-side-by-side').click()
    const pane = page.locator('[data-doc-pane]')
    await expect(frame(pane)).toBeVisible()
    for (const width of [900, 1200]) {
        await resizeMainWindow(app, width, 800)
        const header = pane.locator('[data-pane-header]')
        await expect.poll(() => header.evaluate(el => el.clientWidth)).toBe(width === 900 ? 293 : 443)
        await expect(header.getByText('report.html', { exact: true })).toBeVisible()
        await expect(controls(pane)).toBeVisible()
        const layout = await header.evaluate(el => {
            const box = el.getBoundingClientRect()
            const name = Array.from(el.querySelectorAll('span')).find(span => span.textContent === 'report.html')!
            const title = name.getBoundingClientRect()
            const close = el.querySelector('[data-testid="doc-pane-close"]')!.getBoundingClientRect()
            const zoom = el.querySelector('[aria-label="Document zoom"]')!.getBoundingClientRect()
            const mode = el.querySelector('[data-testid="doc-pane-preview"]')!.getBoundingClientRect()
            const middle = (rect: DOMRect) => rect.top + rect.height / 2
            return {
                nameFits: name.clientWidth >= name.scrollWidth,
                closeFits: close.right <= box.right && Math.abs(middle(title) - middle(close)) < 1,
                controlsFit: zoom.left >= box.left && zoom.right <= mode.left && Math.abs(middle(zoom) - middle(mode)) < 1,
                rows: zoom.top >= title.bottom ? 2 : Math.abs(middle(zoom) - middle(title)) < 1 ? 1 : 0
            }
        })
        expect(layout).toEqual({ nameFits: true, closeFits: true, controlsFit: true, rows: width === 900 ? 2 : 1 })
    }
    await minus(pane).click()
    await expectZoom(pane, 0.9)
    await link(page).click()
    await expectZoom(preview, 0.9)
    await plus(preview).click()
    await expectZoom(preview, 1)
    await expectZoom(pane, 0.9)
    await page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    await plus(pane).click()
    await expectZoom(pane, 1)
    await link(page).click({ modifiers: ['Alt'] })
    await expect(pane).toHaveCount(2)
    await minus(pane.last()).click()
    await expectZoom(pane.last(), 0.9)
    await plus(pane.first()).click()
    await expectZoom(pane.first(), 1.1)
    await expectZoom(pane.last(), 0.9)
    await expect(page.getByTestId('chat-zoom-badge')).toHaveCount(0)
})

test('T1793 only a drawn HTML document offers zoom', async () => {
    const { page } = result
    const preview = page.getByTestId('chat-file-preview')
    await preview.getByTestId('file-preview-source').click()
    await expect(preview.getByTestId('html-doc-source')).toBeVisible()
    await expect(controls(preview)).toHaveCount(0)
    await preview.getByTitle('Close (Esc or Space)').click()
    for (const file of ['notes.md', 'pic.png']) {
        await link(page, file).click()
        await expect(file === 'notes.md' ? preview.getByTestId('file-preview-document') : preview.locator('img')).toBeVisible()
        await expect(controls(preview)).toHaveCount(0)
        await preview.getByTitle('Close (Esc or Space)').click()
    }
    await link(page).click()
    await preview.getByTestId('file-preview-side-by-side').click()
    const pane = page.locator('[data-doc-pane]')
    await expect(controls(pane)).toBeVisible()
    await pane.getByTestId('doc-pane-source').click()
    await expect(pane.getByTestId('html-doc-source')).toBeVisible()
    await expect(controls(pane)).toHaveCount(0)
    await pane.getByTestId('doc-pane-preview').click()
    await expectZoom(pane, 1)
})

test('T1794 zoom preserves uncopied text, page Escape and the close confirmation', async () => {
    const { page } = result
    const preview = page.getByTestId('chat-file-preview')
    const note = frame(preview).contentFrame().locator('textarea')
    await note.pressSequentially('Keep this note')
    await note.press('Escape')
    await expect(preview.getByRole('alertdialog')).toHaveCount(0)
    await plus(preview).click()
    await expectZoom(preview, 1.1)
    await page.keyboard.press('Escape')
    const band = preview.getByTestId('html-doc-leave-confirm')
    await expect(band).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(band).toHaveCount(0)
    await expect(note).toHaveValue('Keep this note')
    await preview.getByTitle('Close (Esc or Space)').click()
    await band.getByRole('button', { name: 'Close anyway' }).click()
    await expect(preview).toHaveCount(0)
    await expect(link(page)).toBeFocused()
})
