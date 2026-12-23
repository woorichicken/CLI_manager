import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T984 — `&Mini …` beside its neighbours (63b0b7c9): a plugin whose own menu opens with `&` shares it — «Macs» first,
 * the plugin's rows under them; after other words the menu is the plugin's alone. The host's Agent in Settings › Remote
 * hosts decides what the box offers. Attached files keep the message here. `T984_SHOTS=<dir>` keeps
 * `<T984_LABEL>-*.png`; `T984_BEFORE=1` takes the same two pictures on the build before and stops.
 */

const SHOTS = process.env.T984_SHOTS
const LABEL = process.env.T984_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T984_BEFORE === '1'
const CHAT = 't984-chat'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f984'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-mac-${name}.png`) })
}

test('T984 a plugin with the same symbol, and the host\'s agent', async () => {
    test.setTimeout(120_000)
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't984-')))
    const project = path.join(home, 'shop')
    fs.mkdirSync(project)
    const plugin = path.join(home, 'hello-todos')
    fs.cpSync(path.join(REPO_ROOT, 'tests/fixtures/plugins/hello-todos'), plugin, { recursive: true })
    const manifest = path.join(plugin, 'climanager-plugin.json')
    fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), mentions: { title: 'Todos', trigger: '&' } }))
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(__dirname, 'fixtures/transcripts/claude/tools.jsonl'), transcript)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t984', name: 'shop', path: project, sessions: [
            { id: CHAT, name: 'Shop lead', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }
        ] }],
        {
            settings: { showSessionStatus: false, showHomeWorkspace: false, portMonitorEnabled: false },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') },
            config: {
                remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini', defaultCwd: '~/shop', enabled: true, createdAt: 1 }],
                plugins: { enabled: true, list: [{ id: 'hello-todos', dir: plugin, enabled: true, source: { kind: 'folder', path: plugin }, installedAt: 1 }] }
            }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, CHAT, 'Claude Code (mock)', 20_000)
    await page.locator(`[data-session-item="${CHAT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const box = page.getByTestId('chat-composer')
    const kinds = () => page.getByTestId('chat-complete-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-kind')))
    await box.click()
    await expect.poll(() => page.evaluate(() => window.api.pluginMentionTriggers()), { timeout: 10_000 }).toEqual(['&'])
    await page.keyboard.type('&')
    await expect(page.locator('[data-testid="chat-complete-row"][data-kind="plugin"]').first()).toBeVisible({ timeout: 10_000 })
    if (!BEFORE_ONLY) {
        await expect(page.getByTestId('chat-complete-group')).toHaveText(['Macs', 'Todos'])
        expect((await kinds())[0]).toBe('mac')
        expect((await kinds()).filter((kind) => kind === 'mac')).toHaveLength(1)
    }
    await shot(page, 'shared-menu')

    if (!BEFORE_ONLY) {
        // after other words the symbol is the plugin's alone
        await page.keyboard.press('Escape')
        await box.fill('')
        await page.keyboard.type('see &')
        await expect(page.getByTestId('chat-complete-group')).toHaveText(['Todos'])
        await page.keyboard.press('Escape')
    }

    // the host's agent, in its form
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-settings', { detail: 'remote-hosts' })))
    await page.getByTestId('remote-hosts-list').getByRole('button', { name: 'Edit' }).click()
    await expect(page.getByTestId('remote-host-form')).toBeVisible()
    if (!BEFORE_ONLY) await page.getByTestId('remote-host-agent').selectOption('codex')
    await shot(page, 'host-form')
    if (BEFORE_ONLY) return
    await page.getByTestId('remote-host-save').click()
    await expect(page.getByTestId('remote-host-form')).toHaveCount(0)
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await box.fill('&Mini look at this')
    await expect(page.getByTestId('chat-mac-note')).toContainText('Opens Codex on Mini · folder ~/shop')

    // a file of this Mac is not there: said before, refused on Enter, nothing opens
    await page.getByTestId('chat-attach-input').setInputFiles({ name: 'shot.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
    await expect(page.getByTestId('chat-attachment')).toHaveAttribute('data-state', 'ready')
    await expect(page.getByTestId('chat-mac-note')).toContainText('Attached files stay on this Mac')
    await box.press('Enter')
    await expect(page.getByTestId('chat-composer-note')).toContainText('take them off')
    await expect(box).toHaveValue('&Mini look at this')
    await expect(page.locator('[data-session-item]')).toHaveCount(1)
})
