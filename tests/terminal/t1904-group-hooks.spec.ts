import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { resizeMainWindow } from './helpers'
import { entry, withMacs } from './fixtures/group-macs'

test('T1904 two apps exchange a rule, edit at its owner and clean up only their own settings', async () => {
    const env = { CLIMANAGER_ALLOW_HOOK_INSTALL: '1', CLIMANAGER_TEST_REMOTE_BRIDGE: 'exit 3' }
    await withMacs({
        Studio: { remoteHosts: [entry('Book')], env },
        Book: { remoteHosts: [entry('Studio')], env }
    }, async ({ Studio, Book }) => {
        const rules = { name: 'Review', text: 'Check before publishing', for: { all: true }, macs: 'group' }
        const list = async () => (await Book.call('GET', '/v1/hooks')).json
        const settings = path.join(Book.box.home, '.claude', 'settings.json')
        const lines = () => fs.existsSync(settings) ? JSON.parse(fs.readFileSync(settings, 'utf8')).hooks?.SessionStart ?? [] : []
        expect((await Studio.call('POST', '/v1/hooks', rules)).status).toBe(400)
        expect((await Book.call('POST', '/v1/bots', { name: 'cli' })).status).toBe(201)
        const { page } = Studio.ctx
        const invalid = await page.evaluate(async () => [
            await window.api.saveTextHook('bad', null as never),
            await window.api.removeTextHook(42 as never),
            await window.api.undoTextHook('bad', [] as never)
        ])
        for (const result of invalid) expect(result).toMatchObject({ ok: false, message: 'Invalid hook request.' })
        await page.keyboard.press('Meta+,')
        await page.getByRole('button', { name: 'Remote hosts' }).click()
        await page.getByTestId('mac-group-confirm').click({ timeout: 15000 })
        await expect.poll(async () => (await list()).group?.macs.length, { timeout: 15000 }).toBe(2)
        const created = await Studio.call('POST', '/v1/hooks', rules)
        expect(created.status, JSON.stringify(created.json)).toBe(201)
        const { id, rev, ownerId } = created.json.hook
        await expect.poll(async () => (await list()).hooks[0]?.id, { timeout: 16000 }).toBe(id)
        expect(Book.config().textHooks ?? []).toEqual([])
        expect(lines()).toHaveLength(2)
        const route = '/v1/hooks/' + id
        const edited = await Book.call('PATCH', route, { rev, text: 'Review before publishing' })
        expect(edited.status, JSON.stringify(edited.json)).toBe(200)
        expect(edited.json.hook).toMatchObject({ ownerId, change: { by: 'group-macs', macId: (await list()).group.me } })
        expect(Studio.config().textGroupHooks[0].text).toBe('Review before publishing')
        expect((await Studio.call('PATCH', route, { rev, enabled: false })).status).toBe(409)
        const received = Book.ctx.page
        await received.keyboard.press('Meta+,')
        await received.getByTestId('settings-category-hooks').click()
        const card = received.locator(`[data-text-hook="${id}"]`)
        await expect(card).toContainText('Review before publishing')
        await card.getByText('Turn off here').click()
        await expect.poll(lines).toHaveLength(0)
        expect(Studio.config().textGroupHooks[0].enabled).toBe(true)
        await card.getByText('Turn on here').click()
        await expect.poll(lines).toHaveLength(2)
        const removed = await Book.call('DELETE', route + '?rev=' + edited.json.hook.rev)
        expect(removed.status, JSON.stringify(removed.json)).toBe(200)
        expect(lines()).toHaveLength(0)
        expect((await list()).hooks).toEqual([])
        const restored = await Book.call('POST', route + '/undo', { ownerId, rev: removed.json.hook.rev })
        expect(restored.status, JSON.stringify(restored.json)).toBe(200)
        expect(lines()).toHaveLength(2)
        expect((await Book.call('POST', '/v1/hooks/receive', { receiving: false })).status).toBe(200)
        expect(lines()).toHaveLength(0)
        expect(JSON.stringify(Book.config().textHookCopies)).not.toContain('Review before publishing')
        expect((await Book.call('POST', '/v1/hooks/receive', { receiving: true })).status).toBe(200)
        await expect.poll(async () => (await list()).hooks[0]?.text, { timeout: 16000 }).toBe('Review before publishing')
        expect(lines()).toHaveLength(2)
        await page.getByTestId('settings-close').click()
        await page.locator('[data-sidebar-remote-bot$="/cli"]').first().click({ button: 'right', timeout: 10000 })
        await page.locator('[data-sidebar-remote-bot-menu] [data-sidebar-bot-settings]').click()
        const section = page.locator('[data-bot-section="hooks"]')
        await expect(section.locator('[data-bot-group-hook]')).toHaveCount(1)
        await section.locator('summary').click()
        await expect(section).toContainText('Review before publishing')
        const shots = process.env.T1902_SHOTS
        if (!shots) return
        await page.keyboard.press('Meta+b')
        await expect(page.getByTestId('sidebar-header')).toHaveCount(0)
        for (const width of [1200, 900]) {
            await resizeMainWindow(Studio.ctx.app, width, 800)
            await page.waitForFunction(w => innerWidth === w, width)
            await section.evaluate(el => el.scrollIntoView({ block: 'center' }))
            await page.waitForTimeout(300)
            await page.screenshot({ path: path.join(shots, `bot-${width}.png`), animations: 'disabled', scale: 'css', style: '.h-6.select-none:has(.lucide-activity) > * { visibility: hidden }' })
        }
    })
})
