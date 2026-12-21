import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT } from './helpers'
import { feedbackCopyText } from '../../src/renderer/src/components/Plugins/PluginFeedbackList'

/**
 * T458 — fb-1212 ecafc21d «(플러그인 피드백 목록) 그래도 copy 는 있어야 함».
 *  - unit: one note as an agent is handed it — its words, `Selector: …` when it points somewhere, and
 *    `Plugin feedback: <plugin>/<id>`;
 *  - app: two notes in hello-todos' list, each card's Copy puts its own text on the system clipboard with «Copied
 *    feedback»; the clipboard is put back afterwards.
 *
 * FB1212_SHOTS=<dir> (+ FB1212_LABEL) saves the list before the checks. Fails on the code before this change: no Copy.
 */

const FIXTURE = path.join(REPO_ROOT, 'tests/fixtures/plugins/hello-todos')
const SHOTS = process.env.FB1212_SHOTS ?? ''
const LABEL = process.env.FB1212_LABEL ?? 'after'

test('T458 unit: the copied text of a note', () => {
    expect(feedbackCopyText({ id: 'f1', pluginId: 'hello-todos', text: 'Show the due date', target: { selector: '#list > li:nth-child(1)', text: 'x' } }))
        .toBe('Show the due date\nSelector: #list > li:nth-child(1)\nPlugin feedback: hello-todos/f1')
    expect(feedbackCopyText({ id: 'f2', pluginId: 'p', text: 'Whole panel', target: { selector: '', text: '' } }))
        .toBe('Whole panel\nPlugin feedback: p/f2')
})

let ctx: LaunchResult | null = null
let savedClipboard: string | null = null
const tempDirs: string[] = []

test.afterEach(async () => {
    if (ctx && savedClipboard !== null) {
        const text = savedClipboard
        await ctx.app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text).catch(() => {})
    }
    savedClipboard = null
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `ecafc21d-${name}-${LABEL}.png`) })
}

test('T458 ecafc21d: each feedback card copies its note, selector and ids', async () => {
    test.setTimeout(150_000)
    const tempDir = (prefix: string): string => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
        tempDirs.push(dir)
        return dir
    }
    const workspaceDir = tempDir('climanager-t458-ws-')
    const pluginDir = path.join(tempDir('climanager-t458-plugin-'), 'hello-todos')
    fs.cpSync(FIXTURE, pluginDir, { recursive: true })
    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t458', name: 'T458', path: workspaceDir, sessions: [{ id: '45800001-0000-4000-8000-000000000001', name: 'plugin dev' }] }],
        {
            env: { CLIMANAGER_HOME: tempDir('climanager-t458-home-') },
            config: {
                plugins: {
                    enabled: true,
                    list: [{ id: 'hello-todos', source: { kind: 'folder', path: pluginDir }, dir: pluginDir, enabled: true, installedAt: 1 }]
                }
            }
        }
    )
    const { app, page } = ctx
    savedClipboard = await app.evaluate(({ clipboard }) => clipboard.readText())
    await page.setViewportSize({ width: 1280, height: 800 })

    const headerButton = page.locator('[data-plugin-header-button="hello-todos"]')
    await expect(headerButton).toBeVisible({ timeout: 15_000 })
    await headerButton.click()
    await expect(page.frameLocator('iframe[data-plugin-frame="hello-todos"]').locator('body')).toHaveAttribute('data-loaded', '3', { timeout: 15_000 })

    const save = (text: string, selector: string) => page.evaluate(
        ([t, s]) => window.api.savePluginFeedback('hello-todos', { text: t, target: { selector: s, text: '' }, capture: null }),
        [text, selector] as const
    )
    expect((await save('Show the due date next to each todo', '#list > li:nth-child(1)')).status).toBe('ok')
    expect((await save('Bigger checkboxes', '#list > li:nth-child(2) input')).status).toBe('ok')

    // with notes kept, the tab's feedback button opens the list
    await page.locator('[data-testid="plugin-tab-feedback"]').click()
    const list = page.locator('[data-plugin-feedback-list="hello-todos"]')
    await expect(list).toBeVisible()
    await expect(list.locator('[data-plugin-feedback-row]')).toHaveCount(2, { timeout: 10_000 })
    await shot(page, 'list')

    const folder = path.join(ctx.userDataDir, 'plugin-feedback', 'hello-todos')
    const kept = fs.readdirSync(folder).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8')) as { id: string; text: string })
    const readClipboard = (): Promise<string> => app.evaluate(({ clipboard }) => clipboard.readText())
    for (const item of kept) {
        const row = list.locator(`[data-plugin-feedback-row="${item.id}"]`)
        const copy = row.getByTestId('plugin-feedback-copy')
        await expect(copy).toBeVisible()
        await copy.click()
        const selector = item.text.startsWith('Show') ? '#list > li:nth-child(1)' : '#list > li:nth-child(2) input'
        await expect.poll(readClipboard).toBe(`${item.text}\nSelector: ${selector}\nPlugin feedback: hello-todos/${item.id}`)
        await expect(list.getByTestId('sidebar-copy-notice')).toContainText('Copied feedback')
    }
    await shot(page, 'copied')
    // the row's other actions stay as they were
    await expect(list.getByTestId('plugin-feedback-edit')).toHaveCount(2)
    expect(ctx.pageErrors).toEqual([])
})
