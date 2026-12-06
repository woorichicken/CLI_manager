import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { activateSession, closeApp, launchAppWithWorkspaces, resizeMainWindow, termState, termText, writeToTerminal, APP_ROOT, type LaunchResult } from './helpers'
import { markerVerdict, logicalText, type MarkerVerdict } from './marker-replay'
import { Terminal } from '@xterm/headless'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'

/**
 * T377 — the real `claude` keeps streaming through an app SIGKILL and the next app shows every line (decision 0023,
 * terminal daemon on). Opt-in: REAL_CLAUDE=1 (spends tokens; model REAL_CLAUDE_MODEL, default sonnet).
 *
 * The same 200-marker answer as T367 (`MARK-001 … END-001` …). While it streams (after MARK-040 is on screen) the app
 * is killed with SIGKILL; Claude keeps running in the daemon. When its transcript has END-200 the app is started again
 * on the same userData at another window size. Counted with T366's counter on the renderer (rows joined), main's
 * mirror (Control API tail 2000) and the transcript. Asserted: no marker missing or broken in any of the three.
 * Duplicates are reported (Claude repaints on the resize the relaunch brings; invariant 7).
 *
 * Sign-in: REAL_CLAUDE_TOKEN_FILE (a setup-token file, read here and handed to claude as CLAUDE_CODE_OAUTH_TOKEN — never
 * printed or written anywhere) or, without it, the Mac's own claude sign-in. HOME is the real one (the transcript is
 * read from ~/.claude/projects); the app's store and CLIMANAGER_HOME are temporary. The folder is new and its trust
 * question is answered Yes. Results: results/<METRICS_LABEL>/t377.json.
 *
 * Helpers below (transcript reading, start-up) follow T367's; they are not shared on purpose (test-only, decision
 * pending — see the report of pty-daemon-develop-1206).
 */

const REAL = process.env.REAL_CLAUDE === '1'
const MODEL = process.env.REAL_CLAUDE_MODEL ?? 'sonnet'
const MARKERS = 200
/** Diagnostic: record claude's bytes and size changes here (fixtures/pty-tap.cjs, T367's recorder). */
const TAP_OUT = process.env.T377_TAP
/**
 * Claude's renderer. 2.1.337 may run «fullscreen» (alt screen, its own virtualized scrollback — a trial it turns on by
 * itself; seen on this Mac): the terminal then has no scrollback to keep, so only `default` counts lines in history.
 */
const TUI = process.env.T377_TUI ?? 'default'
const CLAUDE = `claude --model ${MODEL} --settings '{"tui":"${TUI}"}'`
const LABEL = process.env.METRICS_LABEL ?? 'current'
const RESULTS = path.join(__dirname, 'results', LABEL)
const PROMPT = [
    'Do not use any tools. Reply with exactly 200 lines and nothing else: no intro, no outro, no headings, no bullets,',
    'no numbered list, no code block. Each line is the word MARK, a hyphen, a three-digit zero-padded line number starting',
    'at one, then a plain English sentence about weather or rivers, then a space, the word END, a hyphen and the same',
    'three-digit number. Vary line lengths between 70 and 140 characters.'
].join(' ')

// Started from inside another Claude Code session: the claude it runs must start as a plain one.
for (const key of Object.keys(process.env)) {
    if (key === 'CLAUDECODE' || key === 'CLAUDE_PID' || key === 'CLAUDE_EFFORT' || key.startsWith('CLAUDE_CODE_')) delete process.env[key]
}

test.skip(!REAL, 'opt-in: REAL_CLAUDE=1 (runs a signed-in claude, spends tokens)')

function claudeEnv(): Record<string, string> {
    const file = process.env.REAL_CLAUDE_TOKEN_FILE
    if (!file) return {}
    const token = fs.readFileSync(file, 'utf8').trim()
    return token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}
}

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
        headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't377' }
    })
    expect(response.status).toBe(200)
    return ((await response.json()) as { lines: string[] }).lines
}

const brief = (v: MarkerVerdict) => ({ missing: v.missing, broken: v.broken, dup: v.dup.length, fragments: v.fragments })

let ctx: LaunchResult | null = null
let relaunched: ElectronApplication | null = null
const temps: string[] = []
test.afterAll(async () => {
    if (relaunched) await relaunched.close().catch(() => undefined)
    if (ctx) await closeApp(ctx)
    for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true })
})

test('T377 real claude: an answer streamed across an app SIGKILL is whole after the relaunch', async () => {
    test.setTimeout(20 * 60_000)
    const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't377-claude-')))
    const manager = fs.mkdtempSync(path.join(os.tmpdir(), 't377-home-'))
    temps.push(cwd, manager)
    const env = { CLIMANAGER_HOME: manager, ...claudeEnv() }
    const id = 't377-claude'
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t377', name: 'T377 real claude', path: cwd, sessions: [{ id, name: 'T377-claude', cwd, initialCommand: TAP_OUT
            ? `ELECTRON_RUN_AS_NODE=1 '${require('electron')}' '${path.join(__dirname, 'fixtures', 'pty-tap.cjs')}' '${TAP_OUT}' ${CLAUDE}`
            : CLAUDE }] }],
        { settings: { keepSessionsAcrossRestarts: true, controlApi: { enabled: true, port: 0 } }, env }
    )
    const page = ctx.page
    await resizeMainWindow(ctx.app, 1280, 860)
    await expect.poll(async () => /trust\s+this\s+folder|Claude Code v\d|Not logged in|Invalid API key|login/i.test(await termText(page, id)), { timeout: 90_000 }).toBe(true)
    const startup = await termText(page, id)
    test.skip(/Not logged in|Invalid API key|Please run \/login/i.test(startup) && !/Claude Code v\d/.test(startup), 'claude is not signed in on this Mac (set REAL_CLAUDE_TOKEN_FILE)')
    if (/trust\s+this\s+folder/.test(startup)) {
        await page.waitForTimeout(800)
        await writeToTerminal(page, id, '\x1b[B')
        await page.waitForTimeout(500)
        await writeToTerminal(page, id, '\r')
    }
    await expect.poll(async () => /Claude Code v\d/.test(await termText(page, id)), { timeout: 60_000 }).toBe(true)
    await page.waitForTimeout(4000)
    await writeToTerminal(page, id, PROMPT)
    await page.waitForTimeout(800)
    await writeToTerminal(page, id, '\r')
    await page.waitForTimeout(1200)
    await writeToTerminal(page, id, '\r')
    await expect.poll(async () => (await termText(page, id)).includes('END-040'), { timeout: 240_000, intervals: [500] }).toBe(true)
    const before = await termState(page, id)
    const killedAt = (await termText(page, id)).match(/END-(\d{3})/g)?.at(-1)

    const userDataDir = ctx.userDataDir
    const proc = ctx.app.process()
    const exited = new Promise((resolve) => proc.once('exit', resolve))
    proc.kill('SIGKILL')
    await exited
    temps.push(userDataDir)
    ctx.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 't377-unused-'))
    temps.push(ctx.userDataDir)
    const daemonPid = Number(fs.readFileSync(path.join(userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0])

    // Claude keeps answering with no app attached.
    await expect.poll(() => transcriptText(cwd).includes('END-200'), { timeout: 300_000, intervals: [2000] }).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 8000))
    // What the daemon holds, read by a second client before any app attaches: tells the daemon's copy from the app's.
    const probe = new PtyDaemonClient(ptyDaemonPaths(userDataDir), { execPath: require('electron') as unknown as string, entry: path.join(APP_ROOT, 'out/main/ptyDaemon.js') })
    const taken = await probe.attach(id)
    let daemonCopy: MarkerVerdict | null = null
    let daemonRows = 0
    if (taken) {
        const term = new Terminal({ cols: taken.attach.cols, rows: taken.attach.rows, scrollback: 10_000, scrollOnEraseInDisplay: true, allowProposedApi: true })
        await new Promise<void>((resolve) => term.write(taken.attach.snapshot, resolve))
        daemonCopy = markerVerdict(logicalText(term), MARKERS)
        daemonRows = term.buffer.active.length
        term.dispose()
    }
    probe.disconnect()
    relaunched = await electron.launch({
        args: [path.join(APP_ROOT, 'out/main/index.js')],
        env: { ...process.env, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
    })
    const next: Page = await relaunched.firstWindow()
    await next.waitForFunction(() => Boolean((window as unknown as { __termDebug?: unknown }).__termDebug), undefined, { timeout: 30_000 })
    await expect.poll(() => termText(next, id), { timeout: 60_000 }).toContain('END-200')
    // After the window exists, and the session on screen (a hidden terminal keeps the pty's size — invariant 2).
    await resizeMainWindow(relaunched, 980, 700)
    await activateSession(next, 'T377-claude')
    // Let Claude's repaint for the new size settle.
    let last = ''
    let quietSince = Date.now()
    while (Date.now() - quietSince < 8_000) {
        await next.waitForTimeout(1500)
        const now = await termText(next, id)
        if (now !== last) { last = now; quietSince = Date.now() }
    }
    const after = await termState(next, id)
    const renderer = markerVerdict((await termText(next, id)).split('\n').join(''), MARKERS)
    const mirrorLines = await mirrorRows(path.join(manager, 'control-api.json'), id)
    const mirror = markerVerdict(mirrorLines.join(''), MARKERS)
    const transcript = markerVerdict(transcriptText(cwd), MARKERS)
    const row = {
        model: MODEL, tui: TUI, killedAt, daemonPid,
        before: before && { cols: before.cols, rows: before.rows }, after: after && { cols: after.cols, rows: after.rows },
        daemon: daemonCopy && brief(daemonCopy), daemonRows, renderer: brief(renderer), mirror: brief(mirror), transcript: brief(transcript), mirrorRows: mirrorLines.length
    }
    fs.mkdirSync(RESULTS, { recursive: true })
    fs.writeFileSync(path.join(RESULTS, 't377.json'), JSON.stringify({ schema: 1, generatedAt: new Date().toISOString(), row }, null, 2) + '\n')
    test.info().annotations.push({ type: 'markers', description: JSON.stringify(row) })
    expect.soft({ missing: transcript.missing, broken: transcript.broken }, 'transcript').toEqual({ missing: [], broken: [] })
    expect.soft({ missing: renderer.missing, broken: renderer.broken }, 'renderer').toEqual({ missing: [], broken: [] })
    expect.soft({ missing: mirror.missing, broken: mirror.broken }, 'mirror').toEqual({ missing: [], broken: [] })
})
