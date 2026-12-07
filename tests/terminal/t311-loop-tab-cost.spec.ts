import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, closeApp, getLoopState, launchAppWithWorkspaces, openLoopTab, termState, writeToTerminal } from './helpers'

/**
 * T311 — the Loop tab behind the sessions costs nothing (fb-1204 6a5d4ff2): no IPC either way, no timer.
 *
 * Counted in main, over the same stretch with the tab in front and then behind:
 *   - main → renderer: `loop-update` (LoopManager, on every loop counted) and `cron-state` (Autocron, on every job change)
 *   - renderer → main: `get-workspaces` (the Autocron detail's 3-second session check), `loop-list`, `cron-list`
 * The loop still counts behind the tab (main's state moves); the tab reads it afresh when it comes back.
 * Results: tests/terminal/results/<label>/t311-loop-tab.json.
 */

const PROJECT = 'lp-311'
const TERM = 'term-311-loop'
const LOOP_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/loop-mock.cjs')
const ITERATIONS = 3
const QUIET_MS = 1700
const BURST_MS = 400
const STRETCH_MS = ITERATIONS * (BURST_MS + QUIET_MS) + 4000
const SENDS = ['loop-update', 'cron-state']
const INVOKES = ['get-workspaces', 'loop-list', 'cron-list']
const LABEL = process.env.METRICS_LABEL ?? 'after'

type Counts = Record<string, number>

/** Wraps the main window's send and the counted invoke handlers (test only — Electron keeps them in `_invokeHandlers`). */
async function instrument(ctx: LaunchResult): Promise<void> {
    await ctx.app.evaluate(({ BrowserWindow, ipcMain }, [sends, invokes]) => {
        const g = globalThis as unknown as { __t311: Counts }
        g.__t311 = {}
        const bump = (key: string) => { g.__t311[key] = (g.__t311[key] ?? 0) + 1 }
        const wc = BrowserWindow.getAllWindows()[0].webContents
        const send = wc.send.bind(wc)
        wc.send = (channel: string, ...args: unknown[]) => {
            if (sends.includes(channel)) bump(`send:${channel}`)
            return send(channel, ...args)
        }
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
        for (const channel of invokes) {
            const handler = handlers.get(channel)
            if (!handler) throw new Error(`no handler for ${channel}`)
            handlers.set(channel, (...a: unknown[]) => {
                bump(`invoke:${channel}`)
                return handler(...a)
            })
        }
    }, [SENDS, INVOKES] as [string[], string[]])
}

async function takeCounts(ctx: LaunchResult): Promise<Counts> {
    return ctx.app.evaluate(() => {
        const g = globalThis as unknown as { __t311: Counts }
        const out = { ...g.__t311 }
        g.__t311 = {}
        return out
    })
}

test('T311 the Loop tab behind the sessions: no loop or Autocron IPC, no timer', async () => {
    test.setTimeout(180_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t311-'))
    const ctx: LaunchResult = await launchAppWithWorkspaces(
        [{ id: 'ws-311', name: 'T311WS', path: dir, sessions: [{ id: 's311', name: 'T311 shell' }] }],
        {
            settings: { loopDetection: { countMode: 'settle', debounceMs: 300 } },
            config: {
                loopProjects: [{ id: PROJECT, name: 'T311Loop', path: dir, sourceWorkspaceId: 'ws-311', createdAt: 1700000000000 }],
                loopSessions: [{ id: 'ls-311', loopProjectId: PROJECT, terminalId: TERM, cliToolName: 'claude', status: 'ready', loopCount: 0, lastLoopAt: null, startedAt: 1700000000000 }]
            }
        }
    )
    try {
        const page = await openLoopTab(ctx.page)
        await expect.poll(() => termState(page, TERM), { timeout: 30_000 }).not.toBeNull()
        // a job whose detail is on screen: its session check reads the workspaces every 3 s while in front
        const job = await page.evaluate(() => (window as unknown as { api: { createCron: (i: unknown) => Promise<{ data?: { id: string } }> } }).api
            .createCron({ name: 'T311 job', schedule: '0 3 * * 0', mode: 'new', agent: 'claude', cwd: '/tmp', prompt: 'hi' }))
        const jobId = job.data!.id
        await page.getByTestId('loop-tab-autocron').click()
        await expect(page.getByTestId('autocron-detail')).toContainText('T311 job')
        await instrument(ctx)

        const stretch = async (): Promise<Counts> => {
            await takeCounts(ctx)
            await writeToTerminal(page, TERM, `node ${LOOP_MOCK} ${ITERATIONS} ${QUIET_MS} ${BURST_MS}\r`)
            await page.waitForTimeout(1000)
            // a job change: main sends Autocron state to a tab in front
            await page.evaluate((id) => (window as unknown as { api: { updateCron: (i: string, p: unknown) => Promise<unknown> } }).api.updateCron(id, { enabled: false }), jobId)
            await page.waitForTimeout(STRETCH_MS)
            const counts = await takeCounts(ctx)
            await page.evaluate((id) => (window as unknown as { api: { updateCron: (i: string, p: unknown) => Promise<unknown> } }).api.updateCron(id, { enabled: true }), jobId)
            return counts
        }

        const front = await stretch()
        const loopsAfterFront = (await getLoopState(page)).sessions[0]?.loopCount ?? 0

        // behind the session
        await page.locator('[data-session-item="s311"]').click()
        await expect(page.locator('[data-loop-page]')).not.toHaveAttribute('data-active', 'true')
        await page.waitForTimeout(500)
        const behind = await stretch()
        const loopsAfterBehind = (await getLoopState(page)).sessions[0]?.loopCount ?? 0

        const results = path.join(REPO_ROOT, 'tests', 'terminal', 'results', LABEL)
        fs.mkdirSync(results, { recursive: true })
        fs.writeFileSync(path.join(results, 't311-loop-tab.json'), JSON.stringify({ stretchMs: STRETCH_MS, front, behind, loopsAfterFront, loopsAfterBehind }, null, 2))
        console.log('[T311]', JSON.stringify({ front, behind, loopsAfterFront, loopsAfterBehind }))

        // in front: the counters work (else «0 behind» proves nothing)
        expect(front['send:loop-update'] ?? 0).toBeGreaterThan(0)
        expect(front['send:cron-state'] ?? 0).toBeGreaterThan(0)
        expect(front['invoke:get-workspaces'] ?? 0).toBeGreaterThanOrEqual(2)
        // behind: nothing, either way
        expect(behind).toEqual({})
        // …while the loop still counted in main
        expect(loopsAfterBehind).toBeGreaterThan(loopsAfterFront)

        // back in front: it reads afresh and shows the new count
        await page.locator('[data-page-tab="app:loop"]').click()
        await page.getByTestId('loop-tab-loops').click()
        await expect(page.locator(`[data-loop-project="${PROJECT}"]`)).toContainText(`#${loopsAfterBehind}`)
        expect(ctx.pageErrors).toEqual([])
    } finally {
        await closeApp(ctx)
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
