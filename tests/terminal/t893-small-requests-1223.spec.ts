import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { chat, conversation, mockAgent, resize, showChat, starOf, writeClaude } from './fixtures/starred'
import { sessionMentionsFor } from '../../src/renderer/src/utils/sessionMentions'
import type { TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T893 — five small requests of the 12-23 round:
 *  · 7de45221 a row of the starred list copies its whole message, from where its time stands
 *  · c21799eb the `@` list says which sessions are bots
 *  · 652eb059 the Bots heading and each bot row have a settings button; a row's takes no room until pointed at
 *  · 556aac26 Settings shows the running terminal daemon's version under the app's, amber when it is older
 *  · b283b5c0 a notice's session table folds; a long one starts folded
 *
 * T893_SHOTS=<dir> (+ T893_LABEL) saves captures; T893_BEFORE=1 takes them on a build without the changes and stops.
 */

const SHOTS = process.env.T893_SHOTS
const LABEL = process.env.T893_LABEL ?? 'after'
const BEFORE = process.env.T893_BEFORE === '1'
const ASK = '89300000-0000-4000-8000-00000000a001'
const SCOUT = '89300000-0000-4000-8000-00000000a002'
const LONG_ANSWER = `Allow the firewall first. ${'Then restart the server and look at its log. '.repeat(6).trim()}`

let result: LaunchResult | null = null
let home = ''
test.beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t893-'))) })
test.afterEach(async () => {
    const pidFile = result ? path.join(result.userDataDir, 'pty-daemon', 'daemon.pid') : ''
    const pid = pidFile && fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]) : 0
    if (result) await closeApp(result)
    if (pid) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    result = null
    fs.rmSync(home, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

test('T893 unit: a mention says bot for this Mac\'s bot and, when asked who knows, another Mac\'s', () => {
    const session = (id: string, extra: Partial<TerminalSession> = {}): TerminalSession => ({ id, name: id, cwd: '/', type: 'regular', ...extra }) as TerminalSession
    const workspaces = [{ id: 'w', name: 'W', path: '/', createdAt: 1, sessions: [session('me'), session('mine', { bot: 'scout' }), session('theirs'), session('plain')] }] as unknown as Workspace[]
    const marked = (isRemoteBot?: (s: TerminalSession) => boolean): string[] =>
        sessionMentionsFor({ relations: [], sessionId: 'me', workspaces, isRemoteBot }).filter((row) => row.bot).map((row) => row.id)
    expect(marked()).toEqual(['mine'])
    expect(marked((s) => s.id === 'theirs')).toEqual(['mine', 'theirs'])
})

test('T893 copy a star, tell a bot in the @ list, open bot settings, read the daemon\'s version, fold a notice\'s sessions', async () => {
    test.setTimeout(180_000)
    const claudeDir = path.join(home, 'claude')
    const project = path.join(home, 'shop-web')
    const botHome = path.join(home, 'clim', 'bots', 'scout')
    fs.mkdirSync(project)
    fs.mkdirSync(botHome, { recursive: true })
    fs.writeFileSync(path.join(botHome, 'SOUL.md'), '# scout\n')
    fs.writeFileSync(path.join(botHome, 'MEMORY.md'), '')
    const file = writeClaude(claudeDir, project, conversation(5), ['Why does the server refuse me?', LONG_ANSWER])
    const shells = Array.from({ length: 7 }, (_, i) => ({ id: `t893-shell-${i}`, name: i === 0 ? 'Scout the new logo' : `Build ${i + 1}` }))
    result = await launchAppWithWorkspaces(
        [
            { id: 'w-shop', name: 'shop-web', path: project, sessions: [{ id: ASK, name: 'Server help', cliSessionId: conversation(5), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin'), file) }, ...shells] },
            { id: 'w-scout', name: 'scout', path: botHome, sessions: [{ id: SCOUT, name: 'scout', bot: 'scout' }] }
        ],
        { env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'), CLIMANAGER_TEST_PTY_DAEMON: '1' } }
    )
    const { app, page } = result
    // a bot of another Mac, as that Mac's list gives it: the narrow row with a host name on it
    await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('list-remote-bots')
        ipcMain.handle('list-remote-bots', () => [{ hostId: 'h-mini', hostName: 'Mac mini june', host: 'mini', bots: [{ name: 'content', sessionId: null, needsYou: 4, openItems: 4 }], problem: null }])
    })
    await resize(app, 1200, 800)
    await chooseSidebarView(page, 'list')
    await page.reload()
    await showChat(page, ASK)

    // --- c21799eb ---
    const handoff = page.getByTestId('draft-handoff-notice')
    await handoff.waitFor({ timeout: 5000 }).then(() => handoff.getByRole('button').click()).catch(() => undefined)
    const box = chat(page).getByTestId('chat-composer')
    await box.click()
    await page.keyboard.type('@scout')
    const menuRow = (id: string) => page.locator(`[data-session-mention="${id}"]`)
    await expect(menuRow(SCOUT)).toBeVisible({ timeout: 10_000 })
    await shot(page, 'c21799eb')
    if (!BEFORE) {
        await expect(menuRow(SCOUT).getByTestId('chat-complete-bot')).toHaveText('Bot')
        await expect(page.getByTestId('chat-complete-bot')).toHaveCount(1)
    }
    await page.keyboard.press('Escape')
    await box.fill('')

    // --- 7de45221 ---
    await starOf(page, 'Allow the firewall').click()
    await page.getByTestId('sidebar-starred-toggle').click()
    const star = page.getByTestId('sidebar-starred').getByRole('listitem').first()
    await star.hover()
    await shot(page, '7de45221')
    if (!BEFORE) {
        const copy = star.getByTestId('sidebar-starred-copy')
        await page.mouse.move(700, 500)
        await expect(copy).toHaveCSS('opacity', '0')
        await star.hover()
        await expect(copy).toHaveCSS('opacity', '1')
        const saved = await app.evaluate(({ clipboard }) => clipboard.readText())
        try {
            await copy.click()
            await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(LONG_ANSWER)
            await expect(copy).toHaveAttribute('data-copied', 'true')
            await shot(page, '7de45221-copied')
        } finally {
            await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), saved)
        }
        await expect(star.getByTestId('sidebar-starred-row'), 'copying does not go to the message').not.toHaveAttribute('data-selected', 'true')
        await expect(copy).not.toHaveAttribute('data-copied', 'true')
    }
    await page.getByTestId('sidebar-starred-toggle').click()

    // --- 652eb059 ---
    const remote = page.locator('[data-sidebar-remote-bot="h-mini/content"]')
    await expect(remote).toBeVisible({ timeout: 25_000 })
    const own = page.locator('[data-sidebar-bot="scout"]')
    const nameCut = (): Promise<boolean> => remote.locator('[data-sidebar-bot-name]').evaluate((el) => {
        // scrollWidth is whole pixels: a name short of a fraction is drawn with «…» and would pass
        const words = document.createRange()
        words.selectNodeContents(el)
        return words.getBoundingClientRect().width > el.getBoundingClientRect().width
    })
    await remote.locator('[data-sidebar-bot-row]').hover()
    await shot(page, '652eb059')
    if (!BEFORE) {
        expect(await nameCut(), 'the button takes its room from the host name, not the bot\'s').toBe(false)
        await page.mouse.move(700, 500)
        await expect.poll(() => remote.locator('[data-sidebar-bot-settings]').evaluate((el) => el.getBoundingClientRect().width)).toBe(0)
        const bots = page.locator('[data-page-tab="app:bots"]')
        await page.locator('[data-sidebar-bots-settings]').click()
        await expect(bots).toBeVisible()
        await own.locator('[data-sidebar-bot-row]').hover()
        await own.locator('[data-sidebar-bot-settings]').click()
        await expect(page.locator('[data-bot-detail="scout"], [data-bots-page]').first()).toContainText('scout')
        await shot(page, '652eb059-opened')
        await expect(page.locator(`[data-testid="chat-view"][data-session-id="${SCOUT}"]:visible`), 'the settings button does not open the bot\'s chat').toHaveCount(0)
    }

    // --- b283b5c0 ---
    const post = (text: string) => page.evaluate((draft) => window.api.createNotice(draft as never), { text, target: { all: true }, until: null })
    const posted = await post('Open new work on june when you can.')
    expect(posted.ok, JSON.stringify(posted)).toBe(true)
    await page.locator('[data-notices-button]').click()
    const card = page.locator('[data-notice]').first()
    await expect(card).toBeVisible()
    await shot(page, 'b283b5c0')
    if (!BEFORE) {
        const toggle = card.locator('[data-notice-sessions-toggle]')
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await expect(toggle).toContainText('Sessions (10)')
        await expect(card.locator('[data-notice-session]')).toHaveCount(0)
        await toggle.click()
        await expect(card.locator('[data-notice-session]')).toHaveCount(10)
        await shot(page, 'b283b5c0-open')
        await toggle.click()
        await expect(card.locator('[data-notice-session]')).toHaveCount(0)
    }

    // --- 556aac26 ---
    const openSettings = async (): Promise<void> => {
        await page.keyboard.press('Meta+,')
        await expect(page.getByText('view changelog')).toBeVisible({ timeout: 10_000 })
    }
    await openSettings()
    await shot(page, '556aac26')
    if (BEFORE) return
    const version = page.getByTestId('settings-daemon-version')
    const appVersion = await page.evaluate(() => window.api.getAppVersion())
    await expect(version).toHaveText(`daemon v${appVersion}`)
    await expect(version).not.toHaveAttribute('data-older', 'true')
    // a daemon an earlier app started: its identity says so — and one from before versions were noted says since when
    const identityFile = path.join(result.userDataDir, 'pty-daemon', 'daemon.identity')
    const identity = JSON.parse(fs.readFileSync(identityFile, 'utf8')) as Record<string, unknown>
    const write = (next: Record<string, unknown>): void => fs.writeFileSync(identityFile, JSON.stringify(next) + '\n')
    await page.keyboard.press('Escape')
    write({ ...identity, appVersion: '1.58.0' })
    await openSettings()
    await expect(version).toHaveText('daemon v1.58.0')
    await expect(version).toHaveAttribute('data-older', 'true')
    await shot(page, '556aac26-older')
    await page.keyboard.press('Escape')
    const { appVersion: _noted, ...unnoted } = identity
    write(unnoted)
    await openSettings()
    const day = await page.evaluate((at) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), Number(identity.startedAtMs))
    await expect(version).toHaveText(`daemon since ${day}`)
    write(identity)
})
