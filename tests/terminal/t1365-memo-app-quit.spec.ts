import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/** T1365 — What was typed into a memo just before the app quits is in config.json afterwards. */

const memoOf = (userDataDir: string): string | undefined =>
    JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces.flatMap((workspace: { sessions: Array<{ id: string; memo?: string }> }) => workspace.sessions).find((session: { id: string }) => session.id === 's-quit')?.memo

let ctx: LaunchResult | undefined
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
})

test('a memo typed right before the app quits is kept', async () => {
    ctx = await launchAppWithWorkspaces([{ id: 'ws-quit', name: 'T1365WS', sessions: [{ id: 's-quit', name: 'T1365SESS', memo: 'before' }] }], { settings: { showHomeWorkspace: false } })
    const { app, page, userDataDir } = ctx
    await activateSession(page, 'T1365SESS')
    await page.locator('button[title^="Session Memo (⌘J)"]:visible').click()
    const exited = new Promise<void>((resolve) => app.process().once('exit', () => resolve()))
    await page.locator('textarea[placeholder="Quick notes..."]').fill('typed right before quitting')
    expect(memoOf(userDataDir), 'not saved yet when the app is told to quit').toBe('before')
    await app.evaluate(({ app: electronApp }) => void setImmediate(() => electronApp.quit()))
    await exited
    expect(memoOf(userDataDir)).toBe('typed right before quitting')
})
