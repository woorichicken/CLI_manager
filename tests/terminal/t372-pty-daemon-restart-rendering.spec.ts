import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, termText, termState, writeToTerminal, activateSession, resizeMainWindow, debugCounters, LaunchResult, REPO_ROOT, SeedSession } from './helpers'
import { markerVerdict, MarkerVerdict } from './marker-replay'

/**
 * T372 — the terminal daemon (decision 0023) across an app restart, judged by the rendering invariants.
 *
 * T371 proves a shell survives. These prove the screen does: what the person sees after the next app takes a pty over
 * must be what they would have seen had the app never gone away.
 *
 *  1. A program streams numbered marker lines; the app is SIGKILLed mid-stream and started again at a different
 *     window size. Every marker is in the renderer and in main's mirror exactly once and whole (T366's counter).
 *  2. Hidden sessions at restart: taking them over sends no SIGWINCH (invariant 2); showing one resizes its pty once,
 *     only if the box differs; a hidden one's pty stays put through a window change.
 *  3. A full-screen program on the alternate screen (vim/less shape) when the app dies: after the takeover the screen
 *     is that program's screen, and leaving it brings back the normal screen as it was.
 *  4. Long lines of Hangul, CJK, emoji (ZWJ and wide) written a byte at a time, so UTF-8 sequences are split across
 *     reads — while the app dies and while the next one attaches (held output). No U+FFFD, every line once and whole.
 *
 * The app is killed with SIGKILL so no quit path runs (the daemon keeps everything). The relaunch uses the same
 * userData; the test app's own quit at the end ends the daemon (as «Terminate All & Quit»).
 */

const MARKERS = 200
const UTF_LINES = 120

interface Run {
    dir: string
    env: Record<string, string>
    userDataDir: string
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

function daemonPid(userDataDir: string): number {
    return Number(fs.readFileSync(path.join(userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0])
}

function nodeScript(dir: string, name: string, lines: string[]): string {
    const file = path.join(dir, name)
    fs.writeFileSync(file, lines.join('\n'))
    return `'${process.execPath}' '${file}'`
}

/** `MARK-001 <payload> END-001` … `MARK-200`, 30ms apart, payloads 10–170 chars so they wrap differently per width. */
function markerProgram(dir: string, doneFile: string): string {
    return nodeScript(dir, 'markers.js', [
        "const fs = require('fs')",
        `const total = ${MARKERS}`,
        'let n = 0',
        'const timer = setInterval(() => {',
        '  n++',
        "  const pad = 'abcdefghij'.repeat(17).slice(0, 10 + ((n * 37) % 161))",
        "  process.stdout.write(`MARK-${String(n).padStart(3, '0')} ${pad} END-${String(n).padStart(3, '0')}\\r\\n`)",
        '  if (n === total) {',
        '    clearInterval(timer)',
        `    fs.writeFileSync('${doneFile}', 'done')`,
        '  }',
        '}, 30)',
        'setInterval(() => {}, 1 << 30)'
    ])
}

/** Records the tty size at start and on every SIGWINCH (T41: it must be the foreground program itself). */
function sizeRecorder(dir: string, name: string, file: string): string {
    return nodeScript(dir, `${name}.js`, [
        "const fs = require('fs')",
        `const log = () => fs.appendFileSync('${file}', \`\${process.stdout.rows} \${process.stdout.columns}\\n\`)`,
        'log()',
        "process.stdout.on('resize', log)",
        'setInterval(() => {}, 1 << 30)'
    ])
}

function readSizes(file: string): Array<{ rows: number; cols: number }> {
    if (!fs.existsSync(file)) return []
    return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => {
        const [rows, cols] = line.trim().split(/\s+/).map(Number)
        return { rows, cols }
    })
}

/** A vim/less-shaped program: some normal-screen lines, then the alternate screen with a framed, numbered page. */
function altScreenProgram(dir: string, readyFile: string): string {
    return nodeScript(dir, 'alt.js', [
        "const fs = require('fs')",
        "for (let i = 1; i <= 5; i++) process.stdout.write(`BEFORE-ALT-${i}\\r\\n`)",
        'const draw = () => {',
        '  const rows = process.stdout.rows, cols = process.stdout.columns',
        "  let out = '\\x1b[H\\x1b[2J'",
        "  out += '┌' + '─'.repeat(cols - 2) + '┐'",
        '  for (let r = 2; r < rows; r++) {',
        "    const label = `ALT-ROW-${String(r).padStart(2, '0')} 한글 ${cols}x${rows}`",
        "    out += `\\x1b[${r};1H│` + label.padEnd(cols - 2 - 3, ' ') + '   │'",
        '  }',
        "  out += `\\x1b[${rows};1H└` + '─'.repeat(cols - 2) + '┘'",
        "  out += '\\x1b[2;2H'",
        '  process.stdout.write(out)',
        '}',
        "process.stdout.write('\\x1b[?1049h')",
        'draw()',
        `fs.writeFileSync('${readyFile}', 'ready')`,
        "process.stdout.on('resize', draw)",
        'process.stdin.setRawMode(true)',
        'process.stdin.resume()',
        "process.stdin.on('data', (d) => {",
        "  if (String(d).includes('q')) {",
        "    process.stdout.write('\\x1b[?1049lAFTER-ALT\\r\\n')",
        '    process.exit(0)',
        '  }',
        '})'
    ])
}

/** The line `UTF-nnn …` the UTF-8 program writes; built the same way in the program and in the check. */
const UTF_BODY = '한글 줄바꿈 경계 검사 漢字 🙂 👨‍👩‍👧 é ✓ '

/** Writes each line a byte at a time with tiny pauses, so the pty reader sees UTF-8 sequences cut in half. */
function utf8Program(dir: string, doneFile: string): string {
    return nodeScript(dir, 'utf8.js', [
        "const fs = require('fs')",
        `const body = ${JSON.stringify(UTF_BODY)}`,
        'const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)',
        `for (let n = 1; n <= ${UTF_LINES}; n++) {`,
        "  const line = `UTF-${String(n).padStart(3, '0')} ` + body.repeat(1 + (n % 4)) + `END-${String(n).padStart(3, '0')}\\r\\n`",
        "  const bytes = Buffer.from(line, 'utf8')",
        '  for (let i = 0; i < bytes.length; i++) {',
        '    fs.writeSync(1, bytes.subarray(i, i + 1))',
        '    if (i % 7 === 3) pause(1)',
        '  }',
        '  pause(40)',
        '}',
        `fs.writeFileSync('${doneFile}', 'done')`,
        'setInterval(() => {}, 1 << 30)'
    ])
}

function utfExpected(n: number): string {
    return `UTF-${String(n).padStart(3, '0')} ` + UTF_BODY.repeat(1 + (n % 4)) + `END-${String(n).padStart(3, '0')}`
}

/** Rows joined back into one string; trailing blanks per row are trimmed by the debug reader, so wraps join cleanly. */
function joined(text: string): string {
    return text.split('\n').join('')
}

function utfVerdict(text: string): { missing: number[]; damaged: number[]; dup: number[]; replacement: number } {
    const all = joined(text)
    const verdict = { missing: [] as number[], damaged: [] as number[], dup: [] as number[], replacement: (all.match(/�/g) ?? []).length }
    for (let n = 1; n <= UTF_LINES; n++) {
        const tag = `UTF-${String(n).padStart(3, '0')}`
        const tags = all.split(tag).length - 1
        // A wide character that does not fit the last column moves to the next row and leaves a blank behind:
        // compare with the spaces taken out on both sides.
        const whole = all.replace(/ /g, '').split(utfExpected(n).replace(/ /g, '')).length - 1
        if (tags === 0) verdict.missing.push(n)
        else if (whole === 0) verdict.damaged.push(n)
        if (tags > 1) verdict.dup.push(n)
    }
    return verdict
}

async function mirrorText(manager: string, id: string): Promise<string> {
    const discovery = JSON.parse(fs.readFileSync(path.join(manager, 'control-api.json'), 'utf8'))
    const response = await fetch(`${discovery.url}/v1/sessions/${id}/output?mode=tail&lines=2000`, {
        headers: { Authorization: `Bearer ${discovery.token}` }
    })
    const body = await response.json() as { text?: string; lines?: string[] }
    return body.text ?? (body.lines ?? []).join('\n')
}

function brief(v: MarkerVerdict): { missing: number[]; broken: number[]; dup: number[] } {
    return { missing: v.missing, broken: v.broken, dup: v.dup }
}

test.describe('T372 pty daemon restart rendering', () => {
    let ctx: LaunchResult | null = null
    let relaunched: ElectronApplication | null = null
    const temps: string[] = []
    const leftovers: number[] = []

    test.afterEach(async () => {
        if (relaunched) await relaunched.close().catch(() => undefined)
        relaunched = null
        if (ctx) await closeApp(ctx)
        ctx = null
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    async function launch(name: string, sessions: SeedSession[]): Promise<Run> {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t372-${name}-`))
        temps.push(dir)
        const env = { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') }
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: `T372${name.toUpperCase()}`, path: dir, sessions }], {
            settings: { keepSessionsAcrossRestarts: true, controlApi: { enabled: true, port: 0 } },
            env
        })
        return { dir, env, userDataDir: ctx.userDataDir }
    }

    /** SIGKILL: no quit path runs, so the daemon keeps every pty. userData is kept for the relaunch. */
    async function killApp(run: Run): Promise<number> {
        const pid = daemonPid(run.userDataDir)
        leftovers.push(pid)
        const proc = ctx!.app.process()
        const exited = new Promise((resolve) => proc.once('exit', resolve))
        proc.kill('SIGKILL')
        await exited
        temps.push(run.userDataDir)
        // closeApp deletes ctx.userDataDir; point it at a throwaway folder so the relaunch keeps the real one.
        ctx!.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t372-unused-'))
        temps.push(ctx!.userDataDir)
        expect(alive(pid), 'the daemon outlives the app').toBe(true)
        return pid
    }

    async function relaunch(run: Run, size?: { width: number; height: number }): Promise<Page> {
        relaunched = await electron.launch({
            args: [path.join(REPO_ROOT, 'out/main/index.js')],
            env: {
                ...process.env,
                CLIMANGER_TEST_USERDATA: run.userDataDir,
                CLIMANGER_TERM_DEBUG: '1',
                CLIMANGER_TEST_HEADLESS: '1',
                ...run.env
            } as Record<string, string>
        })
        const page = await relaunched.firstWindow()
        await page.waitForFunction(() => Boolean((window as unknown as { __termDebug?: unknown }).__termDebug), undefined, { timeout: 30_000 })
        // After the window exists: before it, the resize had nothing to act on and the relaunch kept 103 columns.
        if (size) await resizeMainWindow(relaunched, size.width, size.height)
        return page
    }

    test('markers streamed across a SIGKILL are all there, once and whole, after a relaunch at another window size', async () => {
        const dir0 = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t372-prog-'))
        temps.push(dir0)
        const done = path.join(dir0, 'markers-done')
        const run = await launch('markers', [{ id: 's-markers', name: 'markers', initialCommand: markerProgram(dir0, done) }])
        await resizeMainWindow(ctx!.app, 1280, 820)
        const page = ctx!.page
        await expect.poll(() => termText(page, 's-markers'), { timeout: 20_000 }).toMatch(/END-060/)
        const before = await termState(page, 's-markers')
        await killApp(run)
        await expect.poll(() => fs.existsSync(done), { timeout: 20_000 }).toBe(true)

        const next = await relaunch(run, { width: 860, height: 560 })
        await expect.poll(() => termText(next, 's-markers'), { timeout: 30_000 }).toMatch(/END-200/)
        // A hidden terminal keeps the pty's size (invariant 2): show it so the narrower window reaches it.
        await activateSession(next, 'markers')
        await next.waitForTimeout(1500)
        const after = await termState(next, 's-markers')
        expect(after!.cols, `the relaunch is narrower (${before!.cols} → ${after!.cols})`).toBeLessThan(before!.cols)

        const renderer = markerVerdict(joined(await termText(next, 's-markers')), MARKERS)
        const mirror = markerVerdict(joined(await mirrorText(run.env.CLIMANAGER_HOME, 's-markers')), MARKERS)
        test.info().annotations.push({ type: 'markers', description: JSON.stringify({ before: before && { cols: before.cols, rows: before.rows }, after: after && { cols: after.cols, rows: after.rows }, renderer: brief(renderer), mirror: brief(mirror) }) })
        expect.soft(brief(renderer), 'renderer: every marker once and whole').toEqual({ missing: [], broken: [], dup: [] })
        expect.soft(brief(mirror), 'mirror: every marker once and whole').toEqual({ missing: [], broken: [], dup: [] })
    })

    test('hidden sessions taken over at restart get no SIGWINCH; showing one resizes it once', async () => {
        const dir0 = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t372-prog-'))
        temps.push(dir0)
        const files = { a: path.join(dir0, 'h1.txt'), b: path.join(dir0, 'h2.txt'), v: path.join(dir0, 'v.txt') }
        const run = await launch('hidden', [
            { id: 's-visible', name: 'T372VISIBLE', initialCommand: sizeRecorder(dir0, 'v', files.v) },
            { id: 's-hidden-1', name: 'T372HIDDEN1', initialCommand: sizeRecorder(dir0, 'h1', files.a) },
            { id: 's-hidden-2', name: 'T372HIDDEN2', initialCommand: sizeRecorder(dir0, 'h2', files.b) }
        ])
        await activateSession(ctx!.page, 'T372VISIBLE')
        await expect.poll(() => [files.a, files.b, files.v].every((f) => readSizes(f).length >= 1), { timeout: 20_000 }).toBe(true)
        await ctx!.page.waitForTimeout(1000)
        const startA = readSizes(files.a)
        const startB = readSizes(files.b)
        const startV = readSizes(files.v)
        await killApp(run)

        // Same window size: taking the ptys over must not resize anything.
        const next = await relaunch(run)
        await next.getByText('T372VISIBLE').first().waitFor({ timeout: 30_000 })
        await next.waitForFunction(() => ((window as unknown as { __termDebug: { ids: () => string[] } }).__termDebug.ids().length >= 3), undefined, { timeout: 30_000 })
        await activateSession(next, 'T372VISIBLE')
        await next.waitForTimeout(2500)
        expect(readSizes(files.a), 'hidden 1: no SIGWINCH from the takeover').toEqual(startA)
        expect(readSizes(files.b), 'hidden 2: no SIGWINCH from the takeover').toEqual(startB)
        expect(readSizes(files.v), 'visible: same box, no SIGWINCH').toEqual(startV)

        // The window changes while two are hidden: only the visible pty follows, once.
        await resizeMainWindow(relaunched!, 980, 620)
        await next.waitForTimeout(2000)
        expect(readSizes(files.a), 'hidden 1 is held back').toEqual(startA)
        expect(readSizes(files.b), 'hidden 2 is held back').toEqual(startB)
        const visibleNow = readSizes(files.v)
        expect(visibleNow.length - startV.length, 'the visible pty resized once').toBe(1)
        expect(visibleNow.at(-1)).toEqual({ rows: (await termState(next, 's-visible'))!.rows, cols: (await termState(next, 's-visible'))!.cols })
        const hiddenView = await termState(next, 's-hidden-1')
        expect({ rows: hiddenView!.rows, cols: hiddenView!.cols }, 'a hidden view keeps its pty\'s size').toEqual(startA.at(-1))

        // Shown: one resize to the box, view and pty agree.
        await activateSession(next, 'T372HIDDEN1')
        await next.waitForTimeout(2000)
        const sizesA = readSizes(files.a)
        const shown = await termState(next, 's-hidden-1')
        expect(sizesA.length - startA.length, 'shown once: one SIGWINCH').toBe(1)
        expect(sizesA.at(-1)).toEqual({ rows: shown!.rows, cols: shown!.cols })
        expect(readSizes(files.b), 'the other hidden one still untouched').toEqual(startB)
        expect((await debugCounters(next)).ptyResize['s-hidden-2'] ?? 0, 'no pty resize sent for hidden 2').toBe(0)
    })

    test('a full-screen program on the alternate screen is on screen after the takeover, and leaving it restores the normal screen', async () => {
        const dir0 = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t372-prog-'))
        temps.push(dir0)
        const ready = path.join(dir0, 'alt-ready')
        const run = await launch('alt', [{ id: 's-alt', name: 'alt', initialCommand: altScreenProgram(dir0, ready) }])
        await expect.poll(() => fs.existsSync(ready), { timeout: 20_000 }).toBe(true)
        await expect.poll(() => termText(ctx!.page, 's-alt'), { timeout: 10_000 }).toMatch(/ALT-ROW-02/)
        const shownBefore = await termText(ctx!.page, 's-alt')
        await killApp(run)

        const next = await relaunch(run)
        await expect.poll(() => termText(next, 's-alt'), { timeout: 30_000 }).toMatch(/ALT-ROW-02/)
        await next.waitForTimeout(1000)
        const text = await termText(next, 's-alt')
        const state = await termState(next, 's-alt')
        expect(state!.length, 'the alternate screen is active (no scrollback rows)').toBe(state!.rows)
        expect(text, 'the normal screen is not drawn over the full-screen program').not.toContain('BEFORE-ALT')
        expect(text.trimEnd(), 'the same screen as before the app died').toBe(shownBefore.trimEnd())
        for (let r = 2; r < state!.rows; r++) {
            expect(text.split(`ALT-ROW-${String(r).padStart(2, '0')} `).length - 1, `row ${r} once`).toBe(1)
        }

        await writeToTerminal(next, 's-alt', 'q')
        await expect.poll(() => termText(next, 's-alt'), { timeout: 10_000 }).toContain('AFTER-ALT')
        const back = await termText(next, 's-alt')
        for (let i = 1; i <= 5; i++) expect(back.split(`BEFORE-ALT-${i}`).length - 1, `normal line ${i} back, once`).toBe(1)
        expect(back, 'the full-screen page does not leak into the normal screen').not.toContain('ALT-ROW-')
    })

    test('UTF-8 cut across reads and across the reattach boundary arrives whole: no U+FFFD, each line once', async () => {
        const dir0 = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t372-prog-'))
        temps.push(dir0)
        const done = path.join(dir0, 'utf-done')
        const run = await launch('utf', [{ id: 's-utf', name: 'utf', initialCommand: utf8Program(dir0, done) }])
        await resizeMainWindow(ctx!.app, 1100, 760)
        await expect.poll(() => termText(ctx!.page, 's-utf'), { timeout: 20_000 }).toMatch(/END-030/)
        await killApp(run)
        // Relaunch while it is still writing: the takeover's held output starts mid-stream.
        await new Promise((resolve) => setTimeout(resolve, 1200))
        expect(fs.existsSync(done), 'still streaming when the next app attaches').toBe(false)
        const next = await relaunch(run, { width: 900, height: 640 })
        await expect.poll(() => fs.existsSync(done), { timeout: 60_000 }).toBe(true)
        await expect.poll(() => termText(next, 's-utf'), { timeout: 20_000 }).toMatch(new RegExp(`END-${UTF_LINES}`))
        await next.waitForTimeout(1000)
        const renderer = utfVerdict(await termText(next, 's-utf'))
        const mirror = utfVerdict(await mirrorText(run.env.CLIMANAGER_HOME, 's-utf'))
        test.info().annotations.push({ type: 'utf8', description: JSON.stringify({ renderer, mirror }) })
        expect.soft(renderer, 'renderer').toEqual({ missing: [], damaged: [], dup: [], replacement: 0 })
        expect.soft(mirror, 'mirror').toEqual({ missing: [], damaged: [], dup: [], replacement: 0 })
    })
})
