import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, termState, activateSession, resizeMainWindow, LaunchResult, APP_ROOT } from './helpers'

/**
 * T381 — a hidden session taken over from the terminal daemon with an empty history (a program that printed nothing,
 * or a terminal just cleared with Cmd+K) keeps its view at its pty's size (rendering invariant 2, second review ①).
 *
 * The view sized itself to the snapshot only when the snapshot had text: an empty one left the hidden view at the new
 * window's box while the pty kept the size it had in the app that died — the program draws at one width, the view
 * folds it at another, and the mirror (pty size) differs from the screen.
 */

function sizeRecorder(dir: string, name: string, file: string): string {
    const script = path.join(dir, `${name}.js`)
    fs.writeFileSync(script, [
        "const fs = require('fs')",
        `const log = () => fs.appendFileSync('${file}', \`\${process.stdout.rows} \${process.stdout.columns}\\n\`)`,
        'log()',
        "process.stdout.on('resize', log)",
        'setInterval(() => {}, 1 << 30)'
    ].join('\n'))
    return `'${process.execPath}' '${script}'`
}

function lastSize(file: string): { rows: number; cols: number } | null {
    if (!fs.existsSync(file)) return null
    const line = fs.readFileSync(file, 'utf8').trim().split('\n').at(-1)
    if (!line) return null
    const [rows, cols] = line.split(' ').map(Number)
    return { rows, cols }
}

test('T381 a hidden session taken over with an empty history keeps its view at its pty\'s size', async () => {
    test.setTimeout(120_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t381-'))
    const sizes = { quiet: path.join(dir, 'quiet.txt'), cleared: path.join(dir, 'cleared.txt') }
    const env = { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') }
    let ctx: LaunchResult | null = await launchAppWithWorkspaces([{
        id: 'ws', name: 'T381WS', path: dir, sessions: [
            { id: 's-front', name: 'T381FRONT' },
            // Prints nothing: its history is empty.
            { id: 's-quiet', name: 'T381QUIET', initialCommand: sizeRecorder(dir, 'quiet', sizes.quiet) },
            // Prints, then the person clears it (Cmd+K): empty again.
            { id: 's-cleared', name: 'T381CLEARED', initialCommand: `for i in $(seq 1 50); do echo T381-LINE-$i; done; ${sizeRecorder(dir, 'cleared', sizes.cleared)}` }
        ]
    }], { settings: { keepSessionsAcrossRestarts: true }, env })
    let next: ElectronApplication | null = null
    const userDataDir = ctx.userDataDir
    let daemon = 0
    try {
        await resizeMainWindow(ctx.app, 1280, 800)
        // Each at this window's box once, then hidden behind the front session.
        await activateSession(ctx.page, 'T381QUIET')
        await activateSession(ctx.page, 'T381CLEARED')
        await expect.poll(() => lastSize(sizes.cleared), { timeout: 20_000 }).not.toBeNull()
        await ctx.page.evaluate(() => (window as unknown as { api: { clearTerminal: (id: string) => void } }).api.clearTerminal('s-cleared'))
        await activateSession(ctx.page, 'T381FRONT')
        await ctx.page.waitForTimeout(1000)
        const before = { quiet: lastSize(sizes.quiet), cleared: lastSize(sizes.cleared) }
        daemon = Number(fs.readFileSync(path.join(userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0])
        const proc = ctx.app.process()
        const exited = new Promise((resolve) => proc.once('exit', resolve))
        proc.kill('SIGKILL')
        await exited
        ctx = null

        // The next app opens at another size: the two stay hidden behind the front session.
        next = await electron.launch({
            args: [path.join(APP_ROOT, 'out/main/index.js')],
            env: { ...process.env, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
        })
        const page = await next.firstWindow()
        await resizeMainWindow(next, 980, 620)
        await page.waitForFunction(() => ((window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().length ?? 0) >= 3, undefined, { timeout: 30_000 })
        await page.waitForTimeout(2000)
        for (const id of ['quiet', 'cleared'] as const) {
            const view = await termState(page, `s-${id}`)
            const pty = lastSize(sizes[id])
            expect(pty, `${id}: no SIGWINCH from the takeover`).toEqual(before[id])
            expect({ cols: view!.cols, rows: view!.rows }, `${id}: the hidden view is at its pty's size`).toEqual({ cols: pty!.cols, rows: pty!.rows })
        }
        // Shown: one resize to the box, view and pty agree.
        await activateSession(page, 'T381QUIET')
        await page.waitForTimeout(1500)
        const shown = await termState(page, 's-quiet')
        expect(lastSize(sizes.quiet)).toEqual({ rows: shown!.rows, cols: shown!.cols })
    } finally {
        if (next) {
            const pid = next.process().pid
            await Promise.race([next.close(), new Promise((resolve) => setTimeout(resolve, 15_000))]).catch(() => undefined)
            try { process.kill(pid!, 'SIGKILL') } catch { /* gone */ }
        }
        if (ctx) await closeApp(ctx)
        if (daemon) {
            try { process.kill(daemon, 'SIGKILL') } catch { /* gone */ }
        }
        fs.rmSync(dir, { recursive: true, force: true })
        fs.rmSync(userDataDir, { recursive: true, force: true })
    }
})
