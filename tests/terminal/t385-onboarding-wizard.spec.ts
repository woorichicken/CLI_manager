import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, skipFirstRunSetup, termText, type LaunchResult } from './helpers'
import { WHATS_NEW_IDS } from '../../src/renderer/src/components/WhatsNew/whatsNewItems'

/**
 * T385 First run (onboarding-1206), in the real app with a fake HOME:
 *  - the intro film plays from the bundled file (file://), Sound toggles, Esc/Enter/Skip leave it,
 *  - the wizard's four steps act for real: the agent cards read the shell check (CLIMANAGER_AGENT_CLI_FAKE),
 *    the folder is registered, the Control API starts, «Install» leaves a SKILL.md in the fake HOME
 *    (CLIMANAGER_SKILL_INSTALL_FAKE — the real npx never runs in tests), the phone server starts,
 *  - after it a session of the main agent is open in that folder, the + menu puts that agent first,
 *    no checklist card shows, the API and phone stay on in config.json, and the What's new Tip shows once:
 *    its card pages through Map · Board · Phone · Remote hosts (‹ › and ←/→), and Show me opens each one's place,
 *  - «Skip setup» brings the Getting started card instead; an existing user sees none of it.
 */

const SHOTS = process.env.T385_SHOTS
const LABEL = process.env.T385_LABEL ?? 'after'

interface Sandbox { root: string; home: string; bin: string; project: string; climanagerHome: string; tailscale: string }

function makeSandbox(): Sandbox {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 't385-'))
    const home = path.join(root, 'home')
    const project = path.join(root, 'my-project')
    const climanagerHome = path.join(root, 'climanager-home')
    for (const dir of [home, project, climanagerHome]) fs.mkdirSync(dir, { recursive: true })
    // stand-ins, so the session the wizard opens never starts a real agent; .zshrc puts them ahead of path_helper's
    const bin = path.join(root, 'bin')
    fs.mkdirSync(bin)
    for (const name of ['claude', 'codex', 'agy', 'opencode']) {
        fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} stand-in ready"\nexec sleep 600\n`)
        fs.chmodSync(path.join(bin, name), 0o755)
    }
    fs.writeFileSync(path.join(home, '.zshrc'), `export PATH=${JSON.stringify(bin)}:$PATH\n`)
    const tailscale = path.join(root, 'tailscale-status.json')
    fs.writeFileSync(tailscale, JSON.stringify({ BackendState: 'Running', Self: { UserID: 7, DNSName: 'mac.tail0000.ts.net.', TailscaleIPs: ['100.64.0.1'] }, User: { '7': { LoginName: 'person@example.com' } } }))
    return { root, home, bin, project, climanagerHome, tailscale }
}

function readConfig(userDataDir: string): Record<string, any> {
    return JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'))
}

async function shot(page: Page, name: string, app?: LaunchResult['app']): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `t385-${LABEL}-${name}-1280.png`) })
    if (!app) return
    await resizeMainWindow(app, 900, 800)
    await page.waitForTimeout(250)
    await page.screenshot({ path: path.join(SHOTS, `t385-${LABEL}-${name}-900.png`) })
    await resizeMainWindow(app, 1280, 800)
    await page.waitForTimeout(250)
}

async function launch(sandbox: Sandbox, settings: Record<string, unknown>, extraEnv: Record<string, string> = {}): Promise<LaunchResult> {
    const ctx = await launchAppWithWorkspaces(
        [{ id: 'home', name: 'Home', path: sandbox.home, isHome: true, sessions: [] }],
        {
            settings: { controlApi: { enabled: false, port: 0, aiFolderName: 'AI Work' }, phone: { enabled: false, port: 0 }, ...settings },
            noTerminals: true,
            config: { onboarding: {} },
            env: {
                HOME: sandbox.home,
                SHELL: '/bin/zsh',
                PATH: `${sandbox.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
                CLIMANAGER_HOME: sandbox.climanagerHome,
                CLIMANAGER_AGENT_CLI_FAKE: 'claude=installed,codex=installed,agy=missing,opencode=installed',
                CLIMANAGER_SKILL_INSTALL_FAKE: 'ok',
                CLIMANAGER_PHONE_TAILSCALE_STATUS: sandbox.tailscale,
                ...extraEnv
            }
        }
    )
    await resizeMainWindow(ctx.app, 1280, 800)
    return ctx
}

test.describe('T385 first run', () => {
    let ctx: LaunchResult | undefined
    let sandbox: Sandbox | undefined

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        if (sandbox) fs.rmSync(sandbox.root, { recursive: true, force: true })
        sandbox = undefined
    })

    test('film → four steps → a Codex session in the folder, Codex first in +, What\'s new once', async () => {
        test.setTimeout(180_000)
        sandbox = makeSandbox()
        ctx = await launch(sandbox, { hasCompletedOnboarding: false })
        const { page, app, userDataDir } = ctx

        // The film plays from the bundled file
        const film = page.locator('[data-intro-film]')
        await expect(film).toBeVisible({ timeout: 30_000 })
        const video = page.locator('[data-intro-video]')
        await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration), { timeout: 15_000 }).toBeGreaterThan(20)
        expect(await video.evaluate((v: HTMLVideoElement) => v.duration)).toBeLessThan(25)
        await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 10_000 }).toBeGreaterThan(0.3)
        expect(await video.evaluate((v: HTMLVideoElement) => v.src.startsWith('file:'))).toBe(true)
        const sound = page.locator('[data-intro-sound]')
        await expect(sound).toHaveAttribute('data-intro-sound', 'off')
        await sound.click()
        await expect(sound).toHaveAttribute('data-intro-sound', 'on')
        expect(await video.evaluate((v: HTMLVideoElement) => v.muted)).toBe(false)
        await expect(page.locator('[data-getting-started]')).toHaveCount(0)
        await shot(page, '0-film')
        await page.keyboard.press('Escape')
        await expect(film).toHaveCount(0)

        // 1 — main agent
        const wizard = page.locator('[data-setup-wizard]')
        await expect(wizard).toBeVisible()
        for (const agent of ['claude', 'codex', 'agy', 'opencode']) {
            await expect(wizard.locator(`[data-wizard-agent="${agent}"] [data-agent-logo="${agent}"]`)).toBeVisible()
        }
        await expect(wizard.locator('[data-wizard-agent="agy"]')).toHaveAttribute('data-cli-status', 'missing')
        await expect(wizard.locator('[data-wizard-agent="claude"]')).toHaveAttribute('aria-checked', 'true')
        await wizard.locator('[data-wizard-agent="codex"]').click()
        await expect(wizard.locator('[data-wizard-agent="codex"]')).toHaveAttribute('aria-checked', 'true')
        await expect(wizard.locator('[data-wizard-next]')).toHaveText('Continue with Codex')
        await shot(page, '1-agent', app)
        await wizard.locator('[data-wizard-next]').click()

        // 2 — folder: Next waits for one, then registers it with no plain session
        await expect(wizard.locator('[data-wizard-next]')).toBeDisabled()
        await app.evaluate(({ dialog }, dir) => {
            dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as unknown as typeof dialog.showOpenDialog
        }, sandbox.project)
        await wizard.locator('[data-wizard-choose-folder]').click()
        await expect(wizard.locator('[data-wizard-folder-path]')).toContainText('my-project')
        await shot(page, '2-folder', app)
        await wizard.locator('[data-wizard-next]').click()
        await expect.poll(() => (readConfig(userDataDir).workspaces as any[]).filter((w) => w.path === sandbox!.project).map((w) => w.sessions.length)).toEqual([0])

        // 3 — AI: the warning, the API for real, the skill file for real
        await expect(wizard.locator('[data-wizard-ai-warning]')).toContainText('127.0.0.1, token-protected')
        await expect(wizard.locator('[data-wizard-install-command]')).toHaveText('npx skills add woorichicken/climanager-session@climanager-session -g -a codex -y')
        await expect(wizard.locator('[data-wizard-next]')).toBeDisabled()
        await wizard.locator('[data-wizard-turn-on-api]').click()
        await expect(wizard.locator('[data-testid="wizard-api-on"]')).toBeVisible({ timeout: 15_000 })
        await expect(wizard.locator('[data-wizard-ai-warning]')).toHaveCount(0)
        await wizard.locator('[data-wizard-install-skill]').click()
        await expect(wizard.locator('[data-testid="wizard-skill-installed"]')).toBeVisible({ timeout: 15_000 })
        expect(fs.existsSync(path.join(sandbox.home, '.agents/skills/climanager-session/SKILL.md'))).toBe(true)
        await shot(page, '3-ai', app)
        await wizard.locator('[data-wizard-next]').click()

        // 4 — phone: Tailscale read, the server on, the command shown (never run)
        await expect(wizard.locator('[data-testid="wizard-tailscale"]')).toHaveText(/Signed in as person@example\.com/)
        await wizard.locator('[data-wizard-phone-toggle]').click()
        await expect(wizard.locator('[data-testid="wizard-phone-serve-command"]')).toContainText('tailscale serve --bg --https=443 http://127.0.0.1:')
        await expect(wizard.locator('[data-testid="phone-qr"]')).toBeVisible()
        await expect(wizard.locator('[data-wizard-step="3"]')).toContainText('Skill installed')
        await shot(page, '4-phone', app)
        await wizard.locator('[data-wizard-finish]').click()

        // In: a Codex session in the folder, nothing of the first run left, settings kept
        await expect(wizard).toHaveCount(0)
        await expect.poll(() => {
            const ws = (readConfig(userDataDir).workspaces as any[]).find((w) => w.path === sandbox!.project)
            return ws?.sessions.map((s: any) => `${s.name}|${s.templateId}`)
        }).toEqual(['Codex|builtin-codex'])
        const config = readConfig(userDataDir)
        expect(config.settings.hasCompletedOnboarding).toBe(true)
        expect(config.settings.controlApi.enabled).toBe(true)
        expect(config.settings.phone.enabled).toBe(true)
        expect(config.onboarding.mainAgent).toBe('codex')
        await expect(page.locator('[data-getting-started]')).toHaveCount(0)
        const sessionId = (readConfig(userDataDir).workspaces as any[]).find((w) => w.path === sandbox!.project).sessions[0].id
        await expect.poll(() => termText(page, sessionId), { timeout: 20_000 }).toContain('codex stand-in ready')

        // What's new, once: the Tip, stored as seen when it shows
        const tip = page.locator('[data-whats-new-tip="map"]')
        await expect(tip).toBeVisible({ timeout: 10_000 })
        await expect(tip).toContainText(`And ${WHATS_NEW_IDS.length - 1} more to see.`)
        await expect.poll(() => readConfig(userDataDir).onboarding.whatsNewSeen).toEqual([...WHATS_NEW_IDS])
        await shot(page, '5-entered', app)
        await tip.locator('[data-whats-new-tip-show]').click()
        await expect(page.locator('[data-map-page]')).toBeVisible()
        const card = page.locator('[data-whats-new-card]')
        await expect(card).toHaveAttribute('data-whats-new-card', 'map')
        await expect(card.locator('[data-whats-new-count]')).toHaveText(`1 / ${WHATS_NEW_IDS.length}`)
        await expect(card.locator('[data-whats-new-sample="map"]')).toBeVisible()
        await expect(card.locator('[data-whats-new-title] [data-preview-mark]')).toHaveText('Map')
        await expect(card.locator('[data-whats-new-path] kbd')).toHaveText('⌘5')
        await expect(card.locator('[data-whats-new-show]')).toHaveCount(0) // the Map is already in front
        await expect(card.locator('[data-whats-new-prev]')).toBeDisabled()
        await expect(card.locator('[data-whats-new-done]')).toBeFocused()
        await shot(page, '6-map', app)

        // → (the card has the keyboard) — Board; its Show me opens the Board tab and the card stays
        await page.keyboard.press('ArrowRight')
        await expect(card).toHaveAttribute('data-whats-new-card', 'board')
        await expect(card.locator('[data-whats-new-count]')).toHaveText(`2 / ${WHATS_NEW_IDS.length}`)
        await expect(card.locator('[data-whats-new-path] kbd')).toHaveText('⌘4')
        await card.locator('[data-whats-new-show]').click()
        await expect(page.locator('[data-board-page]')).toBeVisible()
        await expect(card).toHaveAttribute('data-whats-new-card', 'board')
        await expect(card.locator('[data-whats-new-show]')).toHaveCount(0)
        await shot(page, '6b-board', app)

        // the Board took the keyboard when it came to front; the card takes it back, so → still pages
        await expect(card.locator('[data-whats-new-done]')).toBeFocused()
        await page.keyboard.press('ArrowRight')
        // Phone; Show me opens Settings › Phone and the card waits behind it
        await expect(card).toHaveAttribute('data-whats-new-card', 'phone')
        await expect(card.locator('[data-whats-new-title] [data-preview-mark]')).toHaveCount(0)
        await expect(card.locator('[data-whats-new-next]')).toBeEnabled()
        await shot(page, '6c-phone', app)
        await card.locator('[data-whats-new-show]').click()
        await expect(page.getByTestId('phone-settings')).toBeVisible()
        await expect(card).toBeHidden()
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()
        await expect(card).toBeVisible()
        await expect(card).toHaveAttribute('data-whats-new-card', 'phone')
        await expect(card.locator('[data-whats-new-done]')).not.toBeFocused() // back from Settings, the card does not grab the keyboard

        // → Remote hosts, then on to the last card: › is off there; ← goes back one
        await card.locator('[data-whats-new-done]').focus()
        await page.keyboard.press('ArrowRight')
        await expect(card).toHaveAttribute('data-whats-new-card', 'remote-hosts')
        await expect(card.locator('[data-whats-new-count]')).toHaveText(`4 / ${WHATS_NEW_IDS.length}`)
        await expect(card.locator('[data-whats-new-sample="remote-hosts"]')).toBeVisible()
        await shot(page, '6d-remote-hosts', app)
        for (let page_ = 5; page_ <= WHATS_NEW_IDS.length; page_++) {
            await page.keyboard.press('ArrowRight')
            const id = WHATS_NEW_IDS[page_ - 1]
            await expect(card).toHaveAttribute('data-whats-new-card', id)
            await expect(card.locator('[data-whats-new-count]')).toHaveText(`${page_} / ${WHATS_NEW_IDS.length}`)
            await expect(card.locator(`[data-whats-new-sample="${id}"]`)).toBeVisible()
            await shot(page, `6e-${id}`, app)
        }
        const last = WHATS_NEW_IDS[WHATS_NEW_IDS.length - 1]
        await expect(card.locator('[data-whats-new-next]')).toBeDisabled()
        await page.keyboard.press('ArrowRight')
        await expect(card).toHaveAttribute('data-whats-new-card', last)
        await page.keyboard.press('ArrowLeft')
        await expect(card).toHaveAttribute('data-whats-new-card', WHATS_NEW_IDS[WHATS_NEW_IDS.length - 2])

        // Esc closes the card only; the Board stays in front
        await page.keyboard.press('Escape')
        await expect(card).toHaveCount(0)
        await expect(page.locator('[data-board-page]')).toBeVisible()

        // + menu: Codex first, marked main
        await page.locator('[data-session-id]').first().click().catch(() => {})
        await page.getByText('my-project').first().click({ button: 'right' })
        const rows = page.locator('[data-builtin-template]')
        await expect(rows.first()).toHaveAttribute('data-builtin-template', 'codex')
        await expect(rows.first()).toHaveAttribute('data-main-agent', 'true')
        await expect(rows.first()).toContainText('main')
        await shot(page, '7-plus')
    })

    test('«Skip setup» brings the checklist card; Enter skips the film; no What\'s new', async () => {
        test.setTimeout(120_000)
        sandbox = makeSandbox()
        ctx = await launch(sandbox, { hasCompletedOnboarding: false })
        const { page, userDataDir } = ctx
        await expect(page.locator('[data-intro-film]')).toBeVisible({ timeout: 30_000 })
        await page.keyboard.press('Enter')
        await expect(page.locator('[data-setup-wizard]')).toBeVisible()
        await page.locator('[data-wizard-skip-setup]').first().click()
        const card = page.locator('[data-getting-started="full"]')
        await expect(card).toBeVisible()
        await expect(card.locator('[data-getting-started-count]')).toHaveText('0/4')
        const config = readConfig(userDataDir)
        expect(config.settings.hasCompletedOnboarding).toBe(true)
        expect(typeof config.onboarding.skippedAt).toBe('number')
        expect(config.onboarding.whatsNewSeen).toBeUndefined()
        expect(config.onboarding.mainAgent).toBeUndefined()
        await shot(page, 'skip-card')
        await page.waitForTimeout(2500)
        await expect(page.locator('[data-whats-new-tip]')).toHaveCount(0)
    })

    test('a failed install says why and offers the command to copy', async () => {
        test.setTimeout(120_000)
        sandbox = makeSandbox()
        ctx = await launch(sandbox, { hasCompletedOnboarding: false }, { CLIMANAGER_SKILL_INSTALL_FAKE: 'no-npx' })
        const { page, app } = ctx
        await skipToStep(page, app, sandbox)
        const wizard = page.locator('[data-setup-wizard]')
        await wizard.locator('[data-wizard-install-skill]').click()
        await expect(wizard.locator('[data-wizard-install-failed="no-npx"]')).toContainText('npx was not found')
        const before = await app.evaluate(({ clipboard }) => clipboard.readText())
        await wizard.locator('[data-wizard-copy-install]').click()
        await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('npx skills add woorichicken/climanager-session@climanager-session -g -a claude-code -y')
        await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), before)
        await shot(page, 'install-failed')
        // «Do this later» moves on without the API or the skill
        await wizard.locator('[data-wizard-later]').click()
        await expect(page.locator('[data-wizard-current]')).toHaveAttribute('data-wizard-current', '4')
    })

    test('an existing user sees no film, no wizard and no card; Show Again starts the film', async () => {
        test.setTimeout(120_000)
        sandbox = makeSandbox()
        ctx = await launch(sandbox, { hasCompletedOnboarding: true })
        const { page } = ctx
        await page.waitForTimeout(2000)
        await expect(page.locator('[data-intro-film]')).toHaveCount(0)
        await expect(page.locator('[data-setup-wizard]')).toHaveCount(0)
        await expect(page.locator('[data-getting-started]')).toHaveCount(0)
        await page.keyboard.press('Meta+Comma')
        await page.getByRole('button', { name: 'Show Again' }).click()
        await expect(page.locator('[data-intro-film]')).toBeVisible()
        await skipFirstRunSetup(page)
        await expect(page.locator('[data-getting-started="full"]')).toBeVisible()
    })
})

async function skipToStep(page: Page, app: LaunchResult['app'], sandbox: Sandbox): Promise<void> {
    await page.locator('[data-intro-skip]').click({ timeout: 30_000 })
    const wizard = page.locator('[data-setup-wizard]')
    await expect(wizard.locator('[data-wizard-agent="claude"]')).toHaveAttribute('aria-checked', 'true')
    await wizard.locator('[data-wizard-next]').click()
    await app.evaluate(({ dialog }, dir) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as unknown as typeof dialog.showOpenDialog
    }, sandbox.project)
    await wizard.locator('[data-wizard-choose-folder]').click()
    await wizard.locator('[data-wizard-next]').click()
    await expect(page.locator('[data-wizard-current]')).toHaveAttribute('data-wizard-current', '3')
}
