import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T941 — bots, 12-23: Map › All draws a rule between two bots, past all the upper one opened (e1c3df5c), and «+ New
 * bot» copies what to tell an agent (b3d49b1b) while Create stays as it was.
 *
 * T941_SHOTS · T941_LABEL save captures; T941_BEFORE=1 only takes them (CLIMANAGER_TEST_APP_ROOT = an older build).
 */

const SHOTS = process.env.T941_SHOTS ?? ''
const LABEL = process.env.T941_LABEL ?? 'after'
const BEFORE = process.env.T941_BEFORE === '1'
const BOTS = ['content', 'event', 'gongmo', 'scout']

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

test('T941 rules between the bots of the Map, and New bot › Copy for agent', async () => {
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
                sessions: [
                    { id: 'lead', name: '제품 팀장' }, { id: 'work', name: '로그인 고치기' },
                    { id: 'e1', name: '인스타 응모' }, { id: 'e2', name: '당첨 확인' }, { id: 'e3', name: '웹 이벤트' },
                    { id: 'g1', name: '요강 읽기' }, { id: 'g2', name: '초안 쓰기' },
                    { id: 'stray', name: '비용 확인' }
                ]
            },
            ...BOTS.map((name) => ({ id: `ws-${name}`, name, path: botHome(name), sessions: [{ id: `b-${name}`, name, bot: name }] }))
        ],
        {
            env: { CLIMANAGER_HOME: home },
            settings: { showHomeWorkspace: false },
            config: {
                sessionRelations: [['lead', 'work'], ['b-event', 'e1'], ['b-event', 'e2'], ['b-event', 'e3'], ['b-gongmo', 'g1'], ['b-gongmo', 'g2']]
                    .map(([from, to], at) => ({ from, to, kind: 'opened', at: at + 1 }))
            }
        }
    )
    const { page, app } = ctx
    await resizeMainWindow(app, 1200, 800)
    await expect(page.locator('[data-sidebar-bot="scout"]')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })

    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    const map = page.locator('[data-map-page][data-active="true"]')
    const all = map.locator('[data-map-scope-all]')
    if (await all.getAttribute('aria-pressed') !== 'true') await all.click()
    await expect(map.locator('[data-map-node="b-scout"]')).toBeVisible({ timeout: 15_000 })
    await shot(page, 'e1c3df5c-map')

    if (!BEFORE) {
        const box = async (id: string) => (await map.locator(`[data-map-node="${id}"]`).boundingBox())!
        const rules = await map.locator('[data-map-bot-rule]').evaluateAll((lines) => lines.map((line) => line.getBoundingClientRect()).map(({ x, y, width }) => ({ x, y, width })))
        expect(rules).toHaveLength(BOTS.length - 1)
        const families = [['b-content'], ['b-event', 'e1', 'e2', 'e3'], ['b-gongmo', 'g1', 'g2'], ['b-scout']]
        for (const [i, rule] of rules.entries()) {
            for (const id of families[i]) expect((await box(id)).y + (await box(id)).height, `${id} is above rule ${i + 1}`).toBeLessThan(rule.y)
            for (const id of families[i + 1]) expect((await box(id)).y, `${id} is under rule ${i + 1}`).toBeGreaterThan(rule.y)
            const last = await box('e1')
            expect(rule.x + rule.width, 'it runs past what a bot opened').toBeGreaterThanOrEqual(last.x + last.width - 1)
        }
    }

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
