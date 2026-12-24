import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { splitAfterSwap } from '../../src/renderer/src/utils/docPanes'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T1490 — two panes of the split trade places by dragging one header onto the other: the pane in use stays the same
 * session, so ⌘W and ⌘K reach the session the person was in.
 */

test.describe('T1490 units', () => {
    test('the pane in use keeps its session when it, or another pane, moves', () => {
        expect(splitAfterSwap(['a', 'b'], 0, 'a', 'b')).toEqual({ sessionIds: ['b', 'a'], activeIndex: 1 })
        expect(splitAfterSwap(['a', 'b'], 0, 'b', 'a')).toEqual({ sessionIds: ['b', 'a'], activeIndex: 1 })
        expect(splitAfterSwap(['a', 'b', 'doc:1'], 1, 'a', 'doc:1')).toEqual({ sessionIds: ['doc:1', 'b', 'a'], activeIndex: 1 })
    })

    test('a session that is not in the split changes nothing', () => {
        expect(splitAfterSwap(['a', 'b'], 1, 'a', 'gone')).toBeNull()
    })
})

test.describe('T1490 app', () => {
    let ctx: LaunchResult | null = null
    let dir = ''

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = null
        if (dir) fs.rmSync(dir, { recursive: true, force: true })
    })

    const paneOrder = (page: Page) => page.locator('[data-pane-header]').evaluateAll((els) => els.map((el) => el.getAttribute('data-pane-header')))

    test('⌘W after a swap closes the session that was in use, not the one that took its place', async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t1490-'))
        ctx = await launchAppWithWorkspaces([
            { id: 'ws', name: 'T1490', path: dir, sessions: [{ id: 's-a', name: 'Alpha' }, { id: 's-b', name: 'Beta' }] }
        ])
        const { page } = ctx
        await page.setViewportSize({ width: 1500, height: 950 })
        await page.locator('[data-session-item="s-a"]').click()
        await expect(page.locator('[data-session-id="s-a"]')).toBeVisible()
        await page.evaluate(() => {
            const dataTransfer = new DataTransfer()
            const row = document.querySelector('[data-session-item="s-b"]')!.parentElement!
            row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }))
            const area = document.querySelector('[data-session-id]')!.parentElement!.parentElement!
            area.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
            row.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }))
        })
        await expect.poll(() => paneOrder(page)).toEqual(['s-a', 's-b'])
        await page.locator('[data-pane-header="s-a"]').click()

        await page.locator('[data-pane-header="s-a"] [draggable="true"]').dragTo(page.locator('[data-pane-header="s-b"]'))
        await expect.poll(() => paneOrder(page)).toEqual(['s-b', 's-a'])

        await page.keyboard.press('Meta+w')
        await expect(page.locator('[data-session-item="s-a"]')).toHaveCount(0)
        await expect(page.locator('[data-session-item="s-b"]')).toHaveCount(1)
    })
})
