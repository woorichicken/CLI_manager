import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/** T972 — the memo of a closed session stays (person 12-23), whichever way it was closed, until it is deleted in the Memos tab. */

let ctx: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const dir = (): string => {
    const made = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t972-'))
    dirs.push(made)
    return made
}

test('T972 closed with ⌘W, over the API and with its workspace: the memo is under «Closed sessions»', async () => {
    test.setTimeout(120_000)
    const home = dir()
    ctx = await launchAppWithWorkspaces([
        { id: 'ws-a', name: 'Store', path: dir(), sessions: [
            { id: 's-key', name: 'By key' },
            { id: 's-api', name: 'By API', memo: 'api one', memoPages: ['api two'] },
            { id: 's-stay', name: 'Stays', memo: 'still open' },
            { id: 's-blank', name: 'No memo' }
        ] },
        { id: 'ws-b', name: 'Old app', path: dir(), sessions: [{ id: 's-ws', name: 'With its workspace', memo: 'went with the folder' }] }
    ], { settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: home } })
    const { app, page, userDataDir } = ctx
    const kept = (): any[] => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).closedMemos ?? []

    // typed and closed at once: the memo's save comes after the session is gone
    await activateSession(page, 'By key')
    await page.locator('[data-session-memo-toggle="s-key"]').click()
    const pad = page.locator('[data-session-memo-panel="s-key"] textarea')
    await pad.fill('typed just before closing')
    await page.keyboard.press('Meta+w')
    await expect(page.locator('[data-session-item="s-key"]')).toHaveCount(0)
    await expect.poll(() => kept().map((m) => [m.sessionId, m.name, m.folder, m.pages])).toEqual([['s-key', 'By key', 'Store', ['typed just before closing']]])

    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf8'))
    for (const id of ['s-api', 's-blank']) {
        const res = await fetch(`${discovery.url}/v1/sessions/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${discovery.token}` } })
        expect(res.status).toBe(200)
    }
    await page.evaluate(() => window.api.removeWorkspace('ws-b', false))
    await expect.poll(() => kept().map((m) => m.sessionId)).toEqual(['s-ws', 's-api', 's-key'])
    // the workspace went over IPC, behind the window's back
    await page.reload()
    await activateSession(page, 'Stays')

    await page.keyboard.press('Meta+6')
    await expect(page.locator('[data-memos-total]')).toHaveText('4 memos')
    await expect(page.locator('[data-memo-card]'), 'folded away at first').toHaveCount(1)
    await page.locator('[data-memos-closed-toggle]').click()
    const old = page.locator('[data-memos-closed] [data-memo-card]')
    await expect(old).toHaveCount(3)
    await expect(old.first().locator('.memo-name')).toHaveText('With its workspace')
    expect(await old.locator('.memo-name').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).length), 'no name is cut').toBe(0)
    if (process.env.T972_SHOTS) await page.screenshot({ path: path.join(process.env.T972_SHOTS, 'memos-closed.png') })

    // nowhere to go to: a click stays; copy works
    await old.first().locator('[data-memo-text]').click()
    await expect(page.locator('[data-page-tab="app:memos"]')).toHaveAttribute('data-active', 'true')
    const before = await app.evaluate(({ clipboard }) => clipboard.readText())
    try {
        await old.first().locator('[data-memo-copy]').click()
        await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('went with the folder')
    } finally {
        await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), before)
    }

    // deleting asks once more
    await old.first().hover()
    await old.first().locator('[data-memo-delete]').click()
    await page.waitForTimeout(300)
    expect(kept()).toHaveLength(3)
    await old.first().locator('[data-memo-delete]').click()
    await expect.poll(() => kept().map((m) => m.sessionId)).toEqual(['s-api', 's-key'])
    await expect(old).toHaveCount(2)
})

test('T972 Show Home Workspace turned off: its memo stays open until the session ends', async () => {
    const home = dir()
    ctx = await launchAppWithWorkspaces([
        { id: 'ws-home', name: 'me@mac', path: dir(), isHome: true, sessions: [{ id: 's-home', name: 'In Home', memo: 'kept from Home' }] },
        { id: 'ws-a', name: 'Store', path: dir(), sessions: [{ id: 's-a', name: 'Other' }] }
    ], { settings: { showHomeWorkspace: true, controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: home } })
    const { page, userDataDir } = ctx
    const config = (): any => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'))
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf8'))
    const res = await fetch(`${discovery.url}/v1/settings`, { method: 'PATCH', headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ showHomeWorkspace: false }) })
    expect(res.status).toBe(200)
    await page.evaluate(() => window.api.getWorkspaces())
    expect(config().workspaces.find((w: any) => w.isHome)?.sessions[0].memo).toBe('kept from Home')
    expect(config().closedMemos ?? []).toEqual([])
    const close = await fetch(`${discovery.url}/v1/sessions/s-home`, { method: 'DELETE', headers: { Authorization: `Bearer ${discovery.token}` } })
    expect(close.status).toBe(200)
    await expect(page.locator('[data-workspace-item="ws-home"]')).toHaveCount(0)
    expect(config().workspaces.some((w: any) => w.isHome)).toBe(false)
    expect(config().closedMemos?.map((m: any) => [m.sessionId, m.pages])).toEqual([['s-home', ['kept from Home']]])
    await page.evaluate(() => window.api.getWorkspaces())
    expect(config().closedMemos).toHaveLength(1)
})
