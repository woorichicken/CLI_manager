import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { holdInHelpers } from './fixtures/held-in-app'
import { closeApp, launchAppWithWorkspaces, waitForBufferText, type LaunchResult } from './helpers'

/**
 * T2080 — a hook waits for its file, and meanwhile a session comes forward behind Settings, as pressing its alert does:
 * the keyboard stays in Settings, no key reaches that session's shell, and after the refusal it is where it was.
 */

let result: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    fs.rmSync(home, { recursive: true, force: true })
})

test('T2080 a session brought forward while a hook is saved gets no key', async () => {
    test.setTimeout(120_000)
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2080-keys-')))
    execFileSync('mkfifo', [path.join(home, 'note.held')])
    const got = path.join(home, 'got')
    result = await launchAppWithWorkspaces([{ id: 'w', name: 'T2080', path: home, sessions: [{ id: 'one', name: 'one' }, { id: 'two', name: 'two' }] }], { env: { HOME: home, ZDOTDIR: home, CLIMANAGER_HOME: path.join(home, 'manager') } })
    const { app, page } = result
    await holdInHelpers(app)
    for (const id of ['two', 'one']) await page.locator(`[data-session-tab="${id}"], [data-session-id="${id}"]`).first().waitFor({ state: 'attached' })
    const forward = (sessionId: string): Promise<void> => app.evaluate(({ BrowserWindow }, id) => {
        for (const window of BrowserWindow.getAllWindows()) window.webContents.send('control-api-session', { type: 'focus', workspaceId: 'w', sessionId: id, byPerson: true })
    }, sessionId)
    await forward('two')
    await page.waitForFunction(() => document.activeElement?.closest('[data-session-id="two"]'))
    // every key this shell gets from now on is in the file
    await page.keyboard.type(`echo REA''DY; cat > '${got}'\n`)
    await waitForBufferText(page, 'two', 'READY', 15_000)
    await forward('one')
    await page.waitForFunction(() => document.activeElement?.closest('[data-session-id="one"]'))

    await page.keyboard.press('Meta+,')
    await page.getByTestId('settings-category-hooks').click()
    await page.getByTestId('text-hook-new').click()
    await page.getByTestId('text-hook-name').fill('Draft')
    await page.getByTestId('text-hook-add-for').selectOption('all:all')
    await page.getByTestId('text-hook-text').fill('Words.\n@~/note.held')
    const inSettings = (): Promise<boolean> => page.evaluate(() => Boolean(document.activeElement?.closest('[data-settings-layer]')))
    for (const [start, field] of [[() => page.getByTestId('text-hook-name').press('Enter'), 'text-hook-name'], [() => page.getByTestId('text-hook-save').click(), 'text-hook-save']] as const) {
        await start()
        await expect(page.getByTestId('text-hook-save')).toHaveText('Saving…')
        await forward('two')
        await page.waitForTimeout(500)
        await page.keyboard.type('leaked\n')
        expect(fs.readFileSync(got, 'utf8'), `${field}: what the shell got`).toBe('')
        expect(await inSettings(), field).toBe(true)
        await expect(page.getByTestId('text-hook-problem')).toContainText('was not opened within 10 seconds', { timeout: 20_000 })
        await expect(page.getByTestId(field)).toBeFocused()
        await forward('one')
        await page.waitForTimeout(200)
    }
    expect(fs.readFileSync(got, 'utf8')).toBe('')
})
