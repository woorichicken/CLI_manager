import { test, expect, Page, ElectronApplication } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, writeToTerminal, waitForBufferText, termState, resizeMainWindow, saveMetrics, LaunchResult } from './helpers'

/**
 * T620 — hidden tabs in the app: renderer/main memory per filled session, switching, and echo while others print (perf-1218).
 * Opt-in: needs `pnpm build`, then
 *   TERM_TAB_PERF=1 npx playwright test tests/terminal/t620-hidden-tabs-perf.spec.ts
 *
 * Every session is a real shell, so the count is capped (TERM_TAB_SESSIONS, default 10, at most 12). 50 and 100
 * sessions are not run: they are the per-session numbers measured here × N, written as estimates in the report.
 * Each session is filled by `seq` typed into its own shell while it is hidden; nothing outside the test's userData runs.
 *
 *   TERM_TAB_SESSIONS=10   filled hidden sessions besides the visible one
 *   TERM_TAB_LINES=2000    lines printed into each (10000 fills the renderer's history)
 *   TERM_TAB_ROUNDS=5      switches / echo samples per condition (medians)
 *   T620_OUT=<dir>         also write t620-hidden-tabs.json there
 *
 * Phases: memory before and after filling (gc forced in both processes) · switch between two filled hidden sessions,
 * plain and right after a window width change while the target was hidden (the reflow happens on show) · echo of a
 * typed character in the visible shell, quiet and while three hidden sessions print · DOM row mutations in a hidden
 * printing terminal against the visible one (does a hidden xterm keep rendering?).
 */

const RUN = process.env.TERM_TAB_PERF === '1'
const MAX_SESSIONS = 12
const SESSIONS = Math.min(Number(process.env.TERM_TAB_SESSIONS ?? 10), MAX_SESSIONS)
const LINES = Number(process.env.TERM_TAB_LINES ?? 2000)
const ROUNDS = Number(process.env.TERM_TAB_ROUNDS ?? 5)
const STREAMERS = 3
const OBSERVE_MS = 2000
const ECHO_TIMEOUT_MS = 3000
const WIDTH_STEP_PX = 160

const HOME = 't620-home'
const ids = Array.from({ length: SESSIONS }, (_, i) => `t620-s${i}`)
const nameOf = (id: string): string => `T620 ${id.slice(5)}`

const FILL = (lines: number): string =>
    `seq -f 'T620 %07g abcdefghijklmnopqrstuvwxyz0123456789' 1 ${lines}; printf 'T620-%s\\n' FILLED-OK\r`
const STREAM = `for i in $(seq 1 400); do seq 1 500; sleep 0.05; done; printf 'T620-%s\\n' STREAM-OK\r`
/** The visible terminal prints during the observation too: its rows must change, or the observer saw nothing at all. */
const VISIBLE_PRINT = `for i in $(seq 1 80); do printf 'T620-VIS %s\\n' $i; sleep 0.05; done; printf 'T620-%s\\n' VIS-OK\r`

function median(values: number[]): number | null {
    if (!values.length) return null
    const sorted = [...values].sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length / 2)]
}

function p95(values: number[]): number | null {
    if (!values.length) return null
    const sorted = [...values].sort((a, b) => a - b)
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

interface Snapshot {
    rendererWorkingSetKB: number
    mainWorkingSetKB: number
    rendererJsHeapUsedBytes: number | null
    mainArrayBuffersBytes: number | null
    mainHeapUsedBytes: number | null
    gcForced: { renderer: boolean; main: boolean }
}

async function snapshot(app: ElectronApplication, page: Page): Promise<Snapshot> {
    const cdp = await page.context().newCDPSession(page)
    let rendererGc = false
    try {
        await cdp.send('HeapProfiler.collectGarbage')
        rendererGc = true
    } catch {
        // CDP may refuse; the numbers are then without a forced gc and say so.
    }
    await cdp.send('Performance.enable')
    const metrics = (await cdp.send('Performance.getMetrics')) as { metrics: Array<{ name: string; value: number }> }
    await cdp.detach()
    const heap = metrics.metrics.find(m => m.name === 'JSHeapUsedSize')?.value ?? null

    const main = await app.evaluate(({ app: electronApp }) => {
        const g = globalThis as unknown as { gc?: () => void }
        const gc = typeof g.gc === 'function'
        if (gc) { g.gc!(); g.gc!() }
        const usage = process.memoryUsage()
        const out = { renderer: 0, main: 0, arrayBuffers: usage.arrayBuffers, heapUsed: usage.heapUsed, gc }
        for (const m of electronApp.getAppMetrics()) {
            if (m.type === 'Browser') out.main += m.memory.workingSetSize
            else if (m.type === 'Tab') out.renderer += m.memory.workingSetSize
        }
        return out
    })
    return {
        rendererWorkingSetKB: main.renderer,
        mainWorkingSetKB: main.main,
        rendererJsHeapUsedBytes: heap,
        // Electron's main reports arrayBuffers 0 (measured 2026-12-18) — read as unavailable, not as zero.
        mainArrayBuffersBytes: main.gc && main.arrayBuffers > 0 ? main.arrayBuffers : null,
        mainHeapUsedBytes: main.gc ? main.heapUsed : null,
        gcForced: { renderer: rendererGc, main: main.gc }
    }
}

/** Click the sidebar row in the page and time it: to the click's return (React commit) and to the second frame after. */
async function timedSwitch(page: Page, id: string): Promise<{ commitMs: number; secondFrameMs: number; visible: boolean }> {
    const row = await page.getByText(nameOf(id), { exact: true }).first().elementHandle()
    if (!row) throw new Error(`no sidebar row for ${id}`)
    return row.evaluate(async (element, sessionId) => {
        const frame = (): Promise<void> => new Promise(resolve => requestAnimationFrame(() => resolve()))
        const start = performance.now()
        ;(element as HTMLElement).click()
        const commitMs = performance.now() - start
        await frame()
        await frame()
        const secondFrameMs = performance.now() - start
        const xterm = document.querySelector(`[data-session-id="${CSS.escape(sessionId)}"] .xterm`)
        const visible = Boolean(xterm && getComputedStyle(xterm).visibility === 'visible')
        return { commitMs, secondFrameMs, visible }
    }, id)
}

/** Types one character into the visible shell and times its echo into the xterm buffer, measured inside the page. */
async function echoMs(page: Page, id: string, mark: string): Promise<number | null> {
    const ms = await page.evaluate(async ([sessionId, text, timeoutMs]) => {
        const w = window as unknown as {
            api: { writeTerminal: (id: string, data: string) => void }
            __termDebug: { text: (id: string, max?: number) => string | null }
        }
        const start = performance.now()
        w.api.writeTerminal(sessionId as string, text as string)
        for (;;) {
            if ((w.__termDebug.text(sessionId as string, 3) ?? '').includes(text as string)) return performance.now() - start
            if (performance.now() - start > (timeoutMs as number)) return null
            await new Promise(resolve => setTimeout(resolve, 0))
        }
    }, [id, mark, ECHO_TIMEOUT_MS] as [string, string, number])
    await writeToTerminal(page, id, '\x15')
    return ms
}

interface RowObservation {
    /** The view's `.xterm-rows` was found and observed — without it a 0 below means nothing. */
    rowsFound: boolean
    /** Output bytes the view received during the window (terminalDebug write counter) — a 0 here means no input. */
    bytesIn: number
    mutations: number
}

/**
 * DOM row mutations per terminal over one window, with what the view received in the same window. A hidden view that
 * keeps rendering shows mutations; one that pauses shows bytes in and 0 mutations — which only means «paused» when
 * its rows were found and output did arrive.
 */
async function rowMutations(page: Page, ids: string[], ms: number): Promise<Record<string, RowObservation>> {
    return page.evaluate(async ([sessionIds, windowMs]) => {
        const debug = (window as unknown as { __termDebug: { counters: () => { writeBytes: Record<string, number> } } }).__termDebug
        const bytesBefore = { ...debug.counters().writeBytes }
        const out: Record<string, { rowsFound: boolean; bytesIn: number; mutations: number }> = {}
        const observers = (sessionIds as string[]).map(sessionId => {
            const rows = document.querySelector(`[data-session-id="${CSS.escape(sessionId)}"] .xterm-rows`)
            out[sessionId] = { rowsFound: Boolean(rows), bytesIn: 0, mutations: 0 }
            const observer = new MutationObserver(records => { out[sessionId].mutations += records.length })
            if (rows) observer.observe(rows, { childList: true, subtree: true, characterData: true, attributes: true })
            return observer
        })
        await new Promise(resolve => setTimeout(resolve, windowMs as number))
        observers.forEach(observer => observer.disconnect())
        const bytesAfter = debug.counters().writeBytes
        for (const sessionId of sessionIds as string[]) out[sessionId].bytesIn = (bytesAfter[sessionId] ?? 0) - (bytesBefore[sessionId] ?? 0)
        return out
    }, [ids, ms] as [string[], number])
}

function renderingVerdict(o: RowObservation): 'no-target' | 'no-input' | 'paused' | 'rendered' {
    if (!o.rowsFound) return 'no-target'
    if (o.bytesIn <= 0) return 'no-input'
    return o.mutations === 0 ? 'paused' : 'rendered'
}

async function cpu(app: ElectronApplication): Promise<{ main: number; renderer: number }> {
    return app.evaluate(({ app: electronApp }) => {
        const out = { main: 0, renderer: 0 }
        for (const m of electronApp.getAppMetrics()) {
            if (m.type === 'Browser') out.main += m.cpu.percentCPUUsage
            else if (m.type === 'Tab') out.renderer += m.cpu.percentCPUUsage
        }
        return out
    })
}

test.describe('T620 hidden tabs in the app (opt-in perf)', () => {
    test.skip(!RUN, 'opt-in: TERM_TAB_PERF=1 (needs pnpm build)')
    test.setTimeout(20 * 60_000)

    let result: LaunchResult | null = null
    test.afterEach(async () => {
        if (result) await closeApp(result)
        result = null
    })

    test('memory, switching and echo with filled hidden sessions', async () => {
        expect(Number.isInteger(SESSIONS) && SESSIONS > STREAMERS, 'need a visible row and three hidden writers').toBe(true)
        expect(Number.isSafeInteger(LINES) && LINES > 0, 'invalid TERM_TAB_LINES').toBe(true)
        expect(Number.isSafeInteger(ROUNDS) && ROUNDS > 0, 'invalid TERM_TAB_ROUNDS').toBe(true)
        expect(Number(process.env.TERM_TAB_SESSIONS ?? 10), `at most ${MAX_SESSIONS} real shells`).toBeLessThanOrEqual(MAX_SESSIONS)
        result = await launchAppWithWorkspaces(
            [{ id: 't620-ws', name: 'T620 perf', sessions: [{ id: HOME, name: 'T620 home' }, ...ids.map(id => ({ id, name: nameOf(id) }))] }],
            { electronArgs: ['--js-flags=--expose-gc'] }
        )
        const { app, page } = result
        await page.getByText('T620 home', { exact: true }).first().click()
        await page.waitForTimeout(3000)

        const before = await snapshot(app, page)
        for (const id of ids) {
            await writeToTerminal(page, id, FILL(LINES))
            await waitForBufferText(page, id, 'T620-FILLED-OK', 120_000, 5)
        }
        await page.waitForTimeout(2000)
        const after = await snapshot(app, page)
        const buffers = await Promise.all(ids.map(id => termState(page, id)))
        for (const state of buffers) expect(state!.length).toBeGreaterThanOrEqual(Math.min(LINES, 10_000))

        const plain: Array<{ commitMs: number; secondFrameMs: number }> = []
        for (let r = 0; r < ROUNDS; r++) {
            for (const id of [ids[0], ids[1]]) {
                const s = await timedSwitch(page, id)
                expect(s.visible).toBe(true)
                plain.push(s)
                await page.waitForTimeout(300)
            }
        }

        const reflow: Array<{ commitMs: number; secondFrameMs: number; colsBefore: number; colsAfter: number }> = []
        const [width, height] = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
        for (let r = 0; r < ROUNDS; r++) {
            await timedSwitch(page, ids[0])
            await page.waitForTimeout(300)
            await resizeMainWindow(app, r % 2 === 0 ? width + WIDTH_STEP_PX : width, height)
            await page.waitForTimeout(500)
            const colsBefore = (await termState(page, ids[1]))!.cols
            const s = await timedSwitch(page, ids[1])
            await page.waitForTimeout(300)
            reflow.push({ ...s, colsBefore, colsAfter: (await termState(page, ids[1]))!.cols })
        }
        await resizeMainWindow(app, width, height)
        await page.waitForTimeout(500)

        await timedSwitch(page, ids[0])
        await page.waitForTimeout(500)
        const quiet: Array<number | null> = []
        for (let r = 0; r < ROUNDS * 2; r++) quiet.push(await echoMs(page, ids[0], `q${r}t620`))

        const streamers = ids.slice(1, 1 + STREAMERS)
        for (const id of streamers) await writeToTerminal(page, id, STREAM)
        await writeToTerminal(page, ids[0], VISIBLE_PRINT)
        await page.waitForTimeout(1500)
        await cpu(app)
        const mutations = await rowMutations(page, [ids[0], ...streamers], OBSERVE_MS)
        const streamingCpu = await cpu(app)
        await waitForBufferText(page, ids[0], 'T620-VIS-OK', 30_000, 5)
        await page.waitForTimeout(500)
        const busy: Array<number | null> = []
        for (let r = 0; r < ROUNDS * 2; r++) busy.push(await echoMs(page, ids[0], `b${r}t620`))
        for (const id of streamers) await writeToTerminal(page, id, '\x03')

        const perSessionRendererKB = (after.rendererWorkingSetKB - before.rendererWorkingSetKB) / SESSIONS
        const metrics = {
            source: 'measured (Electron app, hidden test window, backgroundThrottling off)',
            sessions: SESSIONS,
            lines: LINES,
            cols: buffers[0]!.cols,
            rows: buffers[0]!.rows,
            bufferLengths: buffers.map(state => state!.length),
            memory: { before, after, perSessionRendererKB },
            switchPlain: {
                commitMsMedian: median(plain.map(s => s.commitMs)),
                secondFrameMsMedian: median(plain.map(s => s.secondFrameMs)),
                secondFrameMsP95: p95(plain.map(s => s.secondFrameMs))
            },
            switchAfterHiddenWidthChange: {
                samples: reflow,
                secondFrameMsMedian: median(reflow.map(s => s.secondFrameMs))
            },
            echoMs: {
                quiet: { median: median(quiet.filter((v): v is number => v !== null)), p95: p95(quiet.filter((v): v is number => v !== null)), missed: quiet.filter(v => v === null).length },
                whileHiddenPrint: { streamers: STREAMERS, median: median(busy.filter((v): v is number => v !== null)), p95: p95(busy.filter((v): v is number => v !== null)), missed: busy.filter(v => v === null).length }
            },
            rowMutationsIn2s: {
                visible: { ...mutations[ids[0]], verdict: renderingVerdict(mutations[ids[0]]) },
                hiddenPrinting: streamers.map(id => ({ id, ...mutations[id], verdict: renderingVerdict(mutations[id]) }))
            },
            cpuPercentWhileHiddenPrint: streamingCpu,
            pageErrors: result.pageErrors
        }
        saveMetrics('t620-hidden-tabs', metrics)
        if (process.env.T620_OUT) {
            fs.mkdirSync(process.env.T620_OUT, { recursive: true })
            fs.writeFileSync(path.join(process.env.T620_OUT, 't620-hidden-tabs.json'), JSON.stringify(metrics, null, 2))
        }
        expect(result.pageErrors).toEqual([])
        expect(quiet.filter(v => v === null), 'every echo arrived (quiet)').toEqual([])
        expect(busy.filter(v => v === null), 'every echo arrived (hidden sessions printing)').toEqual([])
        // The observer works: the visible terminal received output and its rows changed.
        expect(renderingVerdict(mutations[ids[0]]), 'visible control').toBe('rendered')
        // Every hidden printer was observed and did receive output, so its count — 0 or not — is a real reading.
        for (const id of streamers) expect(['paused', 'rendered'], `hidden ${id}`).toContain(renderingVerdict(mutations[id]))
    })
})
