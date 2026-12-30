import { expect, test } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { controlApi } from './fixtures/control-api'
import { closeApp, launchAppWithWorkspaces } from './helpers'

test('T2061 the app: a deadline set in the tab is in the store and in the API; one set by the API shows in the tab, and is not written over by a field opened before', async () => {
    const home = mkdtempSync(join(tmpdir(), 'item-due-'))
    const ctx = await launchAppWithWorkspaces([{ name: 'Example', id: 'example', path: home, sessions: [] }], {
        noTerminals: true,
        settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false, portMonitorEnabled: false },
        env: { HOME: home, CLIMANAGER_HOME: join(home, '.climanager'), CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'), ZDOTDIR: home }
    })
    try {
        const api = await controlApi(join(home, '.climanager'))
        const { checklist } = (await api('POST', '/v1/checklists', { title: 'Trip', items: ['Pack', 'Ferry'] })).json
        const { page } = ctx
        const row = (n: number) => page.locator(`[data-checklist-item="${checklist.items[n].id}"]`)
        await page.getByTestId('checklist-chip').click()
        await expect(page.getByTestId('checklist-add-input')).toBeFocused()
        // from the keyboard: no calendar, which would take the Enter and pick today
        await row(1).getByTestId('checklist-item-set-due').press('Enter')
        await page.getByTestId('checklist-item-due-input').fill('2099-01-02')
        await page.getByTestId('checklist-item-due-time').fill('02:00')
        await page.keyboard.press('Enter')
        await expect(row(1).getByTestId('checklist-item-due')).toHaveText('Jan 2, 2099 02:00')
        const stored = () => JSON.parse(readFileSync(join(ctx.userDataDir, 'config.json'), 'utf8')).checklists[0].items.map((item: { due?: string }) => item.due)
        expect(stored()).toEqual([undefined, '2099-01-02 02:00'])
        expect((await api('POST', '/v1/checklists/Trip/items/1', { due: '2099-01-01' })).json.checklist.items.map((item: { due: string }) => item.due)).toEqual(['2099-01-01', '2099-01-02 02:00'])
        await expect(row(0).getByTestId('checklist-item-due')).toHaveText('Jan 1, 2099')
        await row(0).getByTestId('checklist-item-due').press('Enter')
        await expect(page.getByTestId('checklist-item-due-input')).toHaveValue('2099-01-01')
        await api('POST', '/v1/checklists/Trip/items/1', { due: '2099-01-08' })
        await page.getByTestId('checklist-item-due-input').fill('2099-01-06')
        await page.keyboard.press('Enter')
        await expect(page.getByTestId('checklist-owner-problem')).toContainText('changed meanwhile')
        expect(stored()).toEqual(['2099-01-08', '2099-01-02 02:00'])
        await row(0).getByTestId('checklist-item-due').press('Enter')
        await page.getByTestId('checklist-item-due-input').fill('2099-01-01')
        await page.keyboard.press('Enter')
        await expect.poll(stored).toEqual(['2099-01-01', '2099-01-02 02:00'])
        await row(1).getByTestId('checklist-item-due').click()
        await page.getByTestId('checklist-item-due-clear').click()
        await expect(row(1).getByTestId('checklist-item-due')).toHaveCount(0)
        expect(stored()).toEqual(['2099-01-01', undefined])
        // with the mouse the calendar opens on the day it has: the arrow and Enter are the calendar's
        await row(0).getByTestId('checklist-item-due').click()
        await page.waitForTimeout(500)
        await page.keyboard.press('ArrowRight')
        await page.keyboard.press('Enter')
        await expect.poll(stored).toEqual(['2099-01-02', undefined])
    } finally {
        await closeApp(ctx)
        rmSync(home, { recursive: true, force: true })
    }
})
