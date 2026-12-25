import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T1543 (app) — an app started by a test leaves the events of the agents' hooks in `~/.climanager/events` for the person's own
 * app, and takes them in as always in a `CLIMANAGER_HOME` it was given. $HOME is a temporary folder: the app is not started
 * with the real one.
 */

const SWEEPS_MS = 3_000
const TEN_MINUTES_AND_MORE_MS = 11 * 60 * 1000

let home = ''
let ctx: LaunchResult | null = null
let kept: string | undefined

test.beforeEach(() => {
    kept = process.env.CLIMANAGER_HOME
    delete process.env.CLIMANAGER_HOME
    home = fs.mkdtempSync(path.join(os.tmpdir(), 't1543-app-'))
})
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (kept !== undefined) process.env.CLIMANAGER_HOME = kept
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

async function launch(own?: string): Promise<LaunchResult> {
    if (!home.startsWith(os.tmpdir()) || home === os.userInfo().homedir) throw new Error('T1543 needs a temporary home folder')
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'T1543', path: project, sessions: [{ id: 's', name: 'shell' }] }], {
        settings: { showHomeWorkspace: false },
        env: { HOME: home, ...(own ? { CLIMANAGER_HOME: own } : {}) }
    })
    expect(await ctx.app.evaluate(() => process.env.HOME)).toBe(home)
    return ctx
}

const event = JSON.stringify({ climanager: { source: 'claude-hook' }, payload: { hook_event_name: 'Stop', session_id: 'nobody' } })
function leaveEvents(folder: string): void {
    fs.mkdirSync(folder, { recursive: true })
    for (const name of ['ev-new', 'ev-old']) fs.writeFileSync(path.join(folder, name), event)
    const longAgo = new Date(Date.now() - TEN_MINUTES_AND_MORE_MS)
    fs.utimesSync(path.join(folder, 'ev-old'), longAgo, longAgo)
}

test('T1543 app: without a folder of its own it leaves the events where they are, also one that comes while it runs', async () => {
    test.setTimeout(90_000)
    const folder = path.join(home, '.climanager', 'events')
    leaveEvents(folder)
    const { page } = await launch()
    fs.writeFileSync(path.join(folder, 'ev-while-open'), event)
    await page.waitForTimeout(SWEEPS_MS)
    expect(fs.readdirSync(folder).sort()).toEqual(['ev-new', 'ev-old', 'ev-while-open'])
})

test('T1543 app: in a folder of its own it takes them in as they come', async () => {
    test.setTimeout(90_000)
    const own = path.join(home, 'manager')
    const folder = path.join(own, 'events')
    leaveEvents(folder)
    await launch(own)
    await expect.poll(() => fs.readdirSync(folder)).toEqual([])
    fs.writeFileSync(path.join(folder, 'ev-while-open'), event)
    await expect.poll(() => fs.readdirSync(folder)).toEqual([])
})
