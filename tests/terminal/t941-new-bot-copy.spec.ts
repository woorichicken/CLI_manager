import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T941 — «+ New bot» copies what to tell an agent (b3d49b1b) while Create stays as it was.
 *
 * T941_SHOTS · T941_LABEL save captures; T941_BEFORE=1 only takes them (CLIMANAGER_TEST_APP_ROOT = an older build).
 */

const SHOTS = process.env.T941_SHOTS ?? ''
const LABEL = process.env.T941_LABEL ?? 'after'
const BEFORE = process.env.T941_BEFORE === '1'
const BOTS = ['content', 'scout']

let ctx: LaunchResult | null = null
const temp: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

test('T941 New bot › Copy for agent', async () => {
    test.setTimeout(120_000)
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't941-ws-')))
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't941-home-')))
    temp.push(dir, home)
    const botHome = (name: string): string => {
        const folder = path.join(home, 'bots', name)
        fs.mkdirSync(folder, { recursive: true })
        fs.writeFileSync(path.join(folder, 'SOUL.md'), `# ${name}\n`)
        fs.writeFileSync(path.join(folder, 'MEMORY.md'), '')
        return folder
    }
    ctx = await launchAppWithWorkspaces(
        [
            {
                id: 'ws-t941', name: 'Company', path: dir,
                sessions: [{ id: 'lead', name: '제품 팀장' }]
            },
            ...BOTS.map((name) => ({ id: `ws-${name}`, name, path: botHome(name), sessions: [{ id: `b-${name}`, name, bot: name }] }))
        ],
        {
            env: { CLIMANAGER_HOME: home },
            settings: { showHomeWorkspace: false }
        }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect(page.locator('[data-sidebar-bot="scout"]')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })

    await page.locator('[data-sidebar-bots-new]').click()
    const form = page.locator('[data-bots-new-form]')
    await expect(form).toBeVisible()
    await shot(page, 'b3d49b1b-new-bot')
    if (BEFORE) return

    const clipboard = (): Promise<string> => app.evaluate(({ clipboard: board }) => board.readText())
    const kept = await clipboard()
    try {
        const copy = form.locator('[data-bots-new-copy]')
        await copy.click()
        await expect(copy).toHaveText('Copied')
        expect(await clipboard()).toContain('Ask me what the bot is for')
        await form.locator('[data-bots-new-name]').fill('Bad name!')
        await expect(copy).toBeDisabled()
        await form.locator('[data-bots-new-name]').fill('release-notes')
        await form.locator('[data-bots-new-soul]').fill('Writes the release notes')
        await copy.click()
        await expect.poll(clipboard).toContain("clim bot new release-notes --soul 'Writes the release notes'")
        expect(await clipboard()).toContain(`${home}/bots/release-notes/`)
        const inside = await form.evaluate((el) => el.scrollWidth <= el.clientWidth)
        expect(inside, 'nothing sticks out of the sidebar').toBe(true)
    } finally {
        await app.evaluate(({ clipboard: board }, text) => board.writeText(text), kept)
    }
    // copying made nothing; Create still does
    expect(fs.existsSync(path.join(home, 'bots', 'release-notes'))).toBe(false)
    await form.locator('[data-bots-new-create]').click()
    await expect(page.locator('[data-sidebar-bot="release-notes"]')).toBeVisible()
    expect(fs.readFileSync(path.join(home, 'bots', 'release-notes', 'SOUL.md'), 'utf8')).toContain('Writes the release notes')
})
