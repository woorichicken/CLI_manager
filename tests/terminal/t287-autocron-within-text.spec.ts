import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { LaunchResult, closeApp, launchAppWithWorkspaces, openLoopWindow } from './helpers'

/**
 * T287 — QA 12-03 04340d89: the Autocron form's «if within [ ] h» box answers in hours.
 *
 * A value out of range (0, negative, 99999, 1e3, empty) used to come back as the server's
 * `missed.withinMinutes must be a whole number 1-10080` — minutes and an API field name for a box that asks in hours.
 * Now the form says «"If within" must be between 1 and 168 hours.» and saves nothing; 168 (the limit) and 1.5 are fine.
 * The API keeps speaking minutes (T129).
 */

test('T287 04340d89: a bad «if within» value is explained in hours, the limit saves', async () => {
    test.setTimeout(120_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t287-'))
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'ws-287', name: 'T287WS', path: home, sessions: [] }], {})
        const loop = await openLoopWindow(ctx.app, ctx.page)
        await loop.getByTestId('loop-tab-autocron').click()
        await loop.getByTestId('autocron-new').click()
        await loop.getByTestId('autocron-name').fill('T287 within')
        await loop.getByTestId('autocron-form').locator('select').first().selectOption('template')
        await loop.getByPlaceholder('Template name').fill('agent-mock')
        await loop.getByTestId('autocron-cwd').fill(home)
        await loop.getByTestId('autocron-prompt').fill('hello')
        await loop.getByTestId('autocron-schedule').fill('0 8 * * 0')

        const within = loop.getByTestId('autocron-form').locator('input[type="number"]')
        for (const bad of ['0', '-5', '99999', '1000', '169', '']) {
            await within.fill(bad)
            await loop.getByTestId('autocron-save').click()
            await expect(loop.getByTestId('autocron-error'), `within = «${bad}»`).toHaveText('"If within" must be between 1 and 168 hours.')
        }
        await expect(loop.getByTestId('autocron-item')).toHaveCount(0)

        // the box is hidden for skip: what is left in it is not sent, so an empty box cannot bring the server's words back
        await within.fill('')
        await loop.getByTestId('autocron-missed').selectOption('skip')
        await loop.getByTestId('autocron-save').click()
        await expect(loop.getByTestId('autocron-detail')).toContainText('T287 within')
        await expect(loop.getByTestId('autocron-item')).toHaveCount(1)
        await loop.getByTestId('autocron-detail').getByRole('button', { name: 'Edit' }).click()
        await loop.getByTestId('autocron-missed').selectOption('once')
        await loop.getByTestId('autocron-form').locator('input[type="number"]').fill('168')
        await loop.getByTestId('autocron-save').click()
        await expect(loop.getByTestId('autocron-detail')).toContainText('within 168 h')
        await expect(loop.getByTestId('autocron-item')).toHaveCount(1)
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
