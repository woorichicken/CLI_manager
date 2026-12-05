import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, termState, termText, writeToTerminal, type LaunchResult } from './helpers'
import { loadRecording, markerVerdict, replayRecording, resizesWhileStreaming, type MarkerVerdict } from './marker-replay'

/**
 * T367 — the real `claude` streams 200 numbered lines in the app while the window is resized, the
 * session is hidden and shown, and the view goes Chat ↔ Terminal; every line must be on the screen
 * (renderer), in the mirror (main) and in the transcript exactly once and whole (term-loss-1205 lane 3).
 *
 * Opt-in: REAL_CLAUDE=1 (the signed-in `claude` of this Mac, model REAL_CLAUDE_MODEL, default sonnet).
 * HOME is the real one (Claude needs its sign-in); the app's store and CLIMANAGER_HOME are temporary;
 * each scenario runs in a new temporary folder and answers Claude's folder trust question with Yes.
 * The resize and hidden scenarios run claude under fixtures/pty-tap.cjs, which records the bytes and the
 * size changes the app gave it (`script -r` plus SIGWINCH) so a loss can be replayed (T366's replay).
 * The Chat scenario runs claude bare: the Chat toggle needs the app to see claude as the session's agent.
 *
 * Counted with T366's counter (marker-replay.ts). The renderer and the mirror give rows, not logical
 * lines, so their rows are joined without a separator before counting — a marker the terminal wrapped
 * is counted once. Results: results/<METRICS_LABEL>/t367.json, recordings in T367_OUT (or the results folder).
 */

const REAL = process.env.REAL_CLAUDE === '1'
const MODEL = process.env.REAL_CLAUDE_MODEL ?? 'sonnet'
const MARKERS = 200
const LABEL = process.env.METRICS_LABEL ?? 'current'
const RESULTS = path.join(__dirname, 'results', LABEL)
const OUT = process.env.T367_OUT ?? path.join(RESULTS, 't367')
const TAP = path.join(__dirname, 'fixtures', 'pty-tap.cjs')
/** Run one scenario only: resize | hidden | chat. */
const ONLY = process.env.T367_ONLY
const PROMPT = [
    'Do not use any tools. Reply with exactly 200 lines and nothing else: no intro, no outro, no headings, no bullets,',
    'no numbered list, no code block. Each line is the word MARK, a hyphen, a three-digit zero-padded line number starting',
    'at one, then a plain English sentence about weather or rivers, then a space, the word END, a hyphen and the same',
    'three-digit number. Vary line lengths between 70 and 140 characters. After the hundredth line put an empty line, then',
    'a markdown table with 3 columns and 3 data rows whose first column cells are TBL followed by a hyphen and the row',
    'number, then an empty line, then continue with the next numbered line.'
].join(' ')

// This test may be started from inside another Claude Code session; the claude it runs must start as a plain one.
for (const key of Object.keys(process.env)) {
    if (key === 'CLAUDECODE' || key === 'CLAUDE_PID' || key === 'CLAUDE_EFFORT' || key.startsWith('CLAUDE_CODE_')) delete process.env[key]
}

test.skip(!REAL, 'opt-in: REAL_CLAUDE=1 (runs the signed-in claude, spends tokens)')

interface Scenario { id: string; name: string; cwd: string; tapped: boolean }
interface Counted { scenario: string; resizesWhileStreaming?: number; renderer: MarkerVerdict; mirror: MarkerVerdict; transcript: MarkerVerdict; replay?: MarkerVerdict; mirrorRows: number; actions: string[] }

let result: LaunchResult | null = null
const rows: Counted[] = []
test.afterAll(async () => {
    if (result) await closeApp(result)
    fs.mkdirSync(RESULTS, { recursive: true })
    fs.writeFileSync(path.join(RESULTS, 't367.json'), JSON.stringify({ schema: 1, generatedAt: new Date().toISOString(), model: MODEL, markers: MARKERS, rows }, null, 2) + '\n')
})

const electronBinary = (): string => require('electron') as unknown as string
const sh = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`

function transcriptText(cwd: string): string {
    const base = path.join(os.homedir(), '.claude', 'projects')
    const dir = fs.readdirSync(base).find((name) => name.endsWith(path.basename(cwd).replace(/[^A-Za-z0-9]/g, '-')))
    if (!dir) return ''
    let text = ''
    for (const file of fs.readdirSync(path.join(base, dir)).filter((name) => name.endsWith('.jsonl'))) {
        for (const line of fs.readFileSync(path.join(base, dir, file), 'utf8').split('\n')) {
            if (!line) continue
            let record: { type?: string; message?: { content?: Array<{ type: string; text?: string }> } }
            try { record = JSON.parse(line) } catch { continue }
            if (record.type !== 'assistant' || !Array.isArray(record.message?.content)) continue
            for (const part of record.message!.content!) if (part.type === 'text' && part.text) text += part.text + '\n'
        }
    }
    return text
}

async function mirrorRows(discoveryPath: string, id: string): Promise<string[]> {
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
    const response = await fetch(`${discovery.url}/v1/sessions/${id}/output?mode=tail&lines=2000`, {
        headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't367' }
    })
    expect(response.status).toBe(200)
    return ((await response.json()) as { lines: string[] }).lines
}

async function showSession(page: Page, name: string): Promise<void> {
    await page.getByText(name, { exact: true }).first().click()
    await page.waitForTimeout(600)
}

/** Waits for Claude's input box, answering the folder trust question first if it is asked. */
async function startClaude(page: Page, scenario: Scenario): Promise<void> {
    await showSession(page, scenario.name)
    await expect.poll(async () => /trust\s+this\s+folder|Claude Code v\d/.test(await termText(page, scenario.id)), { timeout: 90_000 }).toBe(true)
    if (/trust\s+this\s+folder/.test(await termText(page, scenario.id))) {
        await page.waitForTimeout(800)
        await writeToTerminal(page, scenario.id, '\x1b[B')
        await page.waitForTimeout(500)
        await writeToTerminal(page, scenario.id, '\r')
    }
    await expect.poll(async () => /Claude Code v\d/.test(await termText(page, scenario.id)), { timeout: 60_000 }).toBe(true)
    await page.waitForTimeout(4000)
    await writeToTerminal(page, scenario.id, PROMPT)
    await page.waitForTimeout(800)
    await writeToTerminal(page, scenario.id, '\r')
    await page.waitForTimeout(1200)
    await writeToTerminal(page, scenario.id, '\r')
    await expect.poll(async () => (await termText(page, scenario.id)).includes('MARK-0'), { timeout: 240_000 }).toBe(true)
}

/** The answer is done when the transcript has END-200 and the screen has stopped changing for a while. */
async function waitDone(page: Page, scenario: Scenario): Promise<void> {
    await expect.poll(() => transcriptText(scenario.cwd).includes('END-200'), { timeout: 300_000, intervals: [2000] }).toBe(true)
    let last = ''
    let quietSince = Date.now()
    while (Date.now() - quietSince < 12_000) {
        await page.waitForTimeout(2000)
        const now = await termText(page, scenario.id)
        if (now !== last) { last = now; quietSince = Date.now() }
    }
}

async function count(ctx: LaunchResult, discoveryPath: string, scenario: Scenario, actions: string[]): Promise<Counted> {
    const renderer = markerVerdict((await termText(ctx.page, scenario.id)).split('\n').join(''), MARKERS)
    const mirrorLines = await mirrorRows(discoveryPath, scenario.id)
    const mirror = markerVerdict(mirrorLines.join(''), MARKERS)
    const transcript = markerVerdict(transcriptText(scenario.cwd), MARKERS)
    const tap = path.join(OUT, `${scenario.name}.jsonl`)
    const recording = scenario.tapped && fs.existsSync(tap) ? loadRecording(tap) : undefined
    const replay = recording ? markerVerdict(await replayRecording(recording, 'anchored'), MARKERS) : undefined
    const counted = { scenario: scenario.name, resizesWhileStreaming: recording && resizesWhileStreaming(recording), renderer, mirror, transcript, replay, mirrorRows: mirrorLines.length, actions }
    rows.push(counted)
    test.info().annotations.push({ type: 'markers', description: JSON.stringify({ ...counted, renderer: brief(renderer), mirror: brief(mirror), transcript: brief(transcript), replay: replay && brief(replay) }) })
    return counted
}
const brief = (v: MarkerVerdict) => ({ missing: v.missing, broken: v.broken, dup: v.dup.length, fragments: v.fragments })

test('T367 real claude: no line lost on screen, in the mirror or the transcript', async () => {
    test.setTimeout(30 * 60_000)
    fs.mkdirSync(OUT, { recursive: true })
    const climanagerHome = fs.mkdtempSync(path.join(os.tmpdir(), 't367-home-'))
    const scenarios: Scenario[] = ['resize', 'hidden', 'chat'].map((kind) => ({
        id: `t367-${kind}`, name: `T367-${kind}`, cwd: fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `t367-${kind}-`))), tapped: kind !== 'chat'
    }))
    const command = (s: Scenario) => s.tapped
        ? `ELECTRON_RUN_AS_NODE=1 ${sh(electronBinary())} ${sh(TAP)} ${sh(path.join(OUT, `${s.name}.jsonl`))} claude --model ${MODEL}`
        : `claude --model ${MODEL}`
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t367', name: 'T367 real claude', path: scenarios[0].cwd, sessions: scenarios.map((s) => ({ id: s.id, name: s.name, cwd: s.cwd, initialCommand: command(s) })) }],
        { settings: { controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: climanagerHome } }
    )
    const ctx = result
    const { page, app } = ctx
    const discoveryPath = path.join(climanagerHome, 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const [width, height] = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize() as [number, number])
    const [resize, hidden, chat] = scenarios

    const run = (kind: string) => !ONLY || ONLY === kind

    // 1. Window resizes while the answer streams: width, height, both, and a drag (12 steps 16 ms apart, shrinking then growing).
    if (run('resize')) {
        const actions: string[] = []
        await startClaude(page, resize)
        const plan: Array<[number, number]> = [[width - 320, height], [width, height - 220], [width + 140, height + 120], [width, height]]
        for (let round = 0; round < 3; round++) {
            for (const [w, h] of plan) {
                await resizeMainWindow(app, w, h)
                await page.waitForTimeout(700)
                const state = await termState(page, resize.id)
                const actual = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize().join('x'))
                actions.push(`window ${w}x${h} (is ${actual}) → terminal ${state?.cols}x${state?.rows}`)
            }
            for (let step = 1; step <= 12; step++) await resizeMainWindow(app, width - step * 22, height - step * 15)
            actions.push('drag-shrink')
            await page.waitForTimeout(300)
            for (let step = 11; step >= 0; step--) await resizeMainWindow(app, width - step * 22, height - step * 15)
            await page.waitForTimeout(900)
            const state = await termState(page, resize.id)
            actions.push(`drag-grow → terminal ${state?.cols}x${state?.rows}`)
        }
        await waitDone(page, resize)
        await count(ctx, discoveryPath, resize, actions)
    }

    // 2. The session is hidden while the window changes size, then shown again (renderer waits, pty keeps its size).
    if (run('hidden')) {
        const actions: string[] = []
        await startClaude(page, hidden)
        for (const [w, h] of [[width - 300, height - 200], [width + 120, height + 100], [width, height]] as Array<[number, number]>) {
            await showSession(page, resize.name); actions.push('hide')
            await resizeMainWindow(app, w, h); actions.push(`${w}x${h} while hidden`)
            await page.waitForTimeout(2500)
            await showSession(page, hidden.name); actions.push('show')
            await page.waitForTimeout(2500)
        }
        await waitDone(page, hidden)
        await count(ctx, discoveryPath, hidden, actions)
    }

    // 3. Chat ↔ Terminal while it streams, with a resize under the Chat view.
    if (run('chat')) {
        const actions: string[] = []
        await startClaude(page, chat)
        const toggle = page.getByTestId('view-toggle-chat')
        await expect(toggle).toBeVisible({ timeout: 60_000 })
        for (const [w, h] of [[width - 260, height - 160], [width, height]] as Array<[number, number]>) {
            await toggle.click(); actions.push('chat')
            await page.waitForTimeout(2000)
            await resizeMainWindow(app, w, h); actions.push(`${w}x${h} under chat`)
            await page.waitForTimeout(1500)
            await page.getByTestId('view-toggle-terminal').click(); actions.push('terminal')
            await page.waitForTimeout(2000)
        }
        await waitDone(page, chat)
        await count(ctx, discoveryPath, chat, actions)
    }

    for (const row of rows) {
        expect(row.transcript.missing, `${row.scenario}: the transcript is the reference`).toEqual([])
        // A pty resize must have hit the streaming answer, or the scenario checked nothing. Resizes while the output
        // scrolls are held until it pauses for 200 ms (TerminalView, scroll guard), so a drag lands as one late resize.
        if (row.resizesWhileStreaming !== undefined) expect(row.resizesWhileStreaming, `${row.scenario}: pty resizes while streaming`).toBeGreaterThan(0)
        expect.soft({ scenario: row.scenario, missing: row.renderer.missing, broken: row.renderer.broken }, 'renderer').toEqual({ scenario: row.scenario, missing: [], broken: [] })
        expect.soft({ scenario: row.scenario, missing: row.mirror.missing, broken: row.mirror.broken }, 'mirror').toEqual({ scenario: row.scenario, missing: [], broken: [] })
    }
})
