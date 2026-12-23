import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { withTwoMacs } from './fixtures/two-macs'
import { resizeMainWindow } from './helpers'

/**
 * T891 — decision 0034 slice 5 in two real apps: a loop made on the Mini from the MacBook, with no Loop page open there;
 * its agent gets the prompt once, is ended and begun again by Restart, and is gone after Remove.
 * T891_SHOTS · T891_LABEL save captures; T891_BEFORE=1 only those.
 */

async function shot(page: Page, name: string): Promise<void> {
    if (!process.env.T891_SHOTS) return
    fs.mkdirSync(process.env.T891_SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(process.env.T891_SHOTS, `${name}-${process.env.T891_LABEL ?? 'run'}.png`) })
}

test('T891 a loop on the Mini, made and looked after from the MacBook', async () => {
    test.setTimeout(240_000)
    await withTwoMacs(undefined, async ({ mac, mini, miniCall, macCall, miniHome, root }) => {
        const { page } = mac
        // `claude` in the Mini's shell is the stand-in, never the real one
        fs.writeFileSync(path.join(miniHome, '.zshrc'), `export PATH="${miniHome}:$PATH"\n`)
        const agents = (): string[] => {
            try {
                return execFileSync('pgrep', ['-f', `chat-mock.cjs --transcript ${miniHome}`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
            } catch {
                return []
            }
        }
        const loops = async (): Promise<any[]> => (await miniCall('GET', '/v1/loops')).json.projects
        const said = (words: string): number => fs.readdirSync(path.join(miniHome, '.claude/projects/-h')).reduce((n, file) =>
            n + fs.readFileSync(path.join(miniHome, '.claude/projects/-h', file), 'utf8').split('\n').filter((line) => line.includes('"user"') && line.includes(words)).length, 0)
        await expect.poll(() => agents().length, { message: 'the Mini lead is up', timeout: 30_000 }).toBe(1)
        const before = agents()

        await page.locator('[data-loop-button]').first().click()
        await page.getByTestId('loop-tab-loops').click()
        if (process.env.T891_BEFORE === '1') {
            await page.waitForTimeout(3000)
            return shot(page, '1-made')
        }
        await page.getByTestId('loop-new').click({ timeout: 40_000 })
        const form = page.getByTestId('loop-form')
        await form.getByTestId('loop-form-folder').selectOption({ label: 'Mini work' }, { timeout: 20_000 })
        await form.getByTestId('loop-form-prompt').fill('look at the queue')
        await shot(page, '0-form')
        await form.getByTestId('loop-form-save').click()
        const row = page.getByTestId('loop-owner-item')
        await expect(row).toContainText('Mini work', { timeout: 60_000 })
        await expect(form).toHaveCount(0, { timeout: 30_000 })
        const detail = page.getByTestId('loop-owner-detail')
        await expect(detail.locator('[data-owner-mac]')).toHaveText('Mini')
        expect(await loops()).toMatchObject([{ name: 'Mini work', running: true }])
        await expect.poll(() => said('look at the queue'), { timeout: 60_000 }).toBe(1)
        expect(agents().length, 'one agent').toBe(before.length + 1)
        await expect(row).toContainText(/#[1-9]/, { timeout: 30_000 })
        // its terminal can be looked at from here, under the loop's name
        await expect.poll(async () => (await macCall('GET', '/v1/sessions?scope=all')).json.map((session: { name: string }) => session.name), { timeout: 30_000 }).toContain('Loop · Mini work')
        await shot(page, '1-made')
        // no page opened there for it, and nothing of it is a loop here
        expect(await mini.page.locator('[data-loop-page]').count()).toBe(0)
        expect((await macCall('GET', '/v1/loops')).json.projects).toEqual([])

        const first = agents()
        page.on('dialog', (dialog) => void dialog.accept())
        await detail.getByTestId('loop-owner-restart').click()
        await expect.poll(() => agents().filter((pid) => !first.includes(pid)).length, { timeout: 40_000 }).toBe(1)
        expect(agents(), 'the old one ended first').toHaveLength(before.length + 1)
        expect(said('claude --')).toBe(0)
        await expect(detail.getByTestId('loop-owner-restart')).toBeEnabled({ timeout: 30_000 })

        // looked at on the Mini now: its terminal is there, and nothing is typed into it again
        await mini.page.locator('[data-loop-button]').first().click()
        await mini.page.getByTestId('loop-tab-loops').click()
        await expect(mini.page.locator('[data-loop-project]')).toContainText('Mini work')
        await mini.page.waitForTimeout(2500)
        expect(agents()).toHaveLength(before.length + 1)

        fs.writeFileSync(path.join(root, 'fail-hosts'), 'mini-host\nmini-address\n')
        await expect(detail.getByTestId('loop-owner-readonly')).toContainText('Can\'t reach Mini', { timeout: 60_000 })
        await expect(detail.getByTestId('loop-owner-restart')).toBeDisabled()
        await shot(page, '2-off')
        await resizeMainWindow(mac.app, 900, 700)
        await shot(page, '3-off-narrow')
        await resizeMainWindow(mac.app, 1200, 800)
        fs.rmSync(path.join(root, 'fail-hosts'))
        await expect(detail.getByTestId('loop-owner-readonly')).toHaveCount(0, { timeout: 60_000 })

        await detail.getByTestId('loop-owner-remove').click()
        await expect(row).toHaveCount(0, { timeout: 40_000 })
        expect(await loops()).toEqual([])
        await expect.poll(() => agents().length, { timeout: 15_000 }).toBe(before.length)
    })
})
