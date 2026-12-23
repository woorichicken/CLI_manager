import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { Terminal } from '@xterm/headless'
import { PtyDaemonClient, ptyDaemonPaths, type DaemonPty } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { commandTransport } from '../../src/main/ptyDaemon/remoteTransport'
import { PTY_DAEMON_SCROLLBACK } from '../../src/main/ptyDaemon/protocol'
import { resizeKeepingBottom } from '../../src/shared/terminalResize'
import { APP_ROOT, saveMetrics } from './helpers'
import { loadRecording, logicalText, markerVerdict, replayRecording, resizesWhileStreaming } from './marker-replay'

/**
 * T911 — 361e4b77: what the MacBook's copy of a session holds after its sizes changed while a real Claude Code 2.1.337
 * answered (T366's recordings, 200 numbered lines). The Mini's app resizes its own pty; the MacBook watches through the
 * bridge as TerminalManager does — «told»: the daemon says each size in its place in the output (1.59.0 on) — «older»:
 * it says nothing, so the MacBook attaches again after each change. T911_OLD_DAEMON=<1.58.0's ptyDaemon.js> runs
 * «older» on the real thing. Numbers: results/<METRICS_LABEL>/t911-<way>-<recording>.json.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const FIXTURES = path.join(__dirname, 'fixtures', 'claude-337-markers')
const MARKERS = 200
const RECORDINGS = ['width', 'height', 'burst', 'flap-height', 'flap-both', 'flap-width'] as const
/** Recordings whose old-width copies outgrow the 2000 rows a daemon keeps: T411 loses the same first markers. */
const OUTGROWS = new Set<string>(['flap-both', 'flap-width'])

const PLAYER = `
const fs = require('fs'), dir = process.argv[2], total = Number(fs.readFileSync(dir + '/count', 'utf8'))
let next = 0
require('child_process').execSync('stty raw -echo -opost', { stdio: [0, 'ignore', 'ignore'] })
process.stdin.on('data', (d) => { for (let i = 0; i < d.length && next < total; i++) fs.writeSync(1, fs.readFileSync(dir + '/' + next++)) })
fs.writeFileSync(dir + '/ready', '')
`

for (const way of ['told', 'older'] as const) {
    for (const name of RECORDINGS) {
        test(`T911 ${way} · ${name}: the other Mac's copy keeps every line`, async () => {
            const recording = loadRecording(path.join(FIXTURES, `${name}.jsonl.gz`))
            const work = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t911-'))
            const oldDaemon = way === 'older' ? process.env.T911_OLD_DAEMON : undefined
            const paths = ptyDaemonPaths(path.join(work, 'ud'))
            fs.mkdirSync(path.join(work, 'ud'))
            const host = new PtyDaemonClient(paths, { execPath: electronBinary, entry: oldDaemon ?? path.join(APP_ROOT, 'out/main/ptyDaemon.js') })
            const mac = new PtyDaemonClient(ptyDaemonPaths(path.join(work, 'unused')), { execPath: '/nonexistent', entry: '' }, {
                transport: commandTransport('sh', ['-c', 'ELECTRON_RUN_AS_NODE=1 exec "$0" "$1" --user-data "$2"', electronBinary, path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js'), path.join(work, 'ud')], 'mini', { ...process.env })
            })
            const view = new Terminal({ cols: recording.cols, rows: recording.rows, scrollback: 10_000, scrollOnEraseInDisplay: true, allowProposedApi: true })
            let daemonPid = 0
            try {
                const chunks = path.join(work, 'chunks')
                fs.mkdirSync(chunks)
                const output = recording.events.filter((event): event is { t: number; d: string } => 'd' in event)
                output.forEach((event, i) => fs.writeFileSync(path.join(chunks, String(i)), event.d))
                fs.writeFileSync(path.join(chunks, 'count'), String(output.length))
                fs.writeFileSync(path.join(work, 'player.js'), PLAYER)
                await host.ensure()
                daemonPid = host.daemon!.pid
                const own: DaemonPty = await host.spawn({ id: name, file: process.execPath, args: [path.join(work, 'player.js'), chunks], cwd: work, cols: recording.cols, rows: recording.rows, env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' } })
                let received = 0
                let added = 0
                own.onData((data) => { received += data.length })
                own.onScreenSaved = () => { added += 4 }
                await expect.poll(() => fs.existsSync(path.join(chunks, 'ready')), { timeout: 15_000 }).toBe(true)

                const watched = (await mac.attach(name))!.pty
                let told = 0
                let seen = 0
                watched.onData((data) => {
                    seen += data.length
                    view.write(data)
                })
                watched.onHostSize = (cols, rows) => {
                    told++
                    if (way === 'told') view.write('', () => resizeKeepingBottom(view, cols, rows))
                }
                watched.onReattached = async (attach) => {
                    await new Promise<void>((resolve) => view.write('', resolve))
                    view.reset()
                    view.resize(attach.cols, attach.rows)
                    view.write(attach.snapshot)
                    watched.confirmAttached()
                }
                watched.confirmAttached()

                let expected = 0
                let redraws = Promise.resolve()
                let resizes = 0
                for (const event of recording.events) {
                    if ('d' in event) {
                        expected += event.d.length
                        own.write('x')
                        const deadline = Date.now() + 15_000
                        while (received < expected + added) {
                            if (Date.now() > deadline) throw new Error('the player stalled')
                            await new Promise((resolve) => setImmediate(resolve))
                        }
                    } else {
                        own.resize(event.cols, event.rows)
                        resizes++
                        if (way === 'older') redraws = redraws.then(() => mac.reattach(watched))
                    }
                }
                await redraws
                if (way === 'told') await expect.poll(() => seen, { timeout: 15_000 }).toBe(received)
                else await mac.reattach(watched)
                await new Promise((resolve) => setTimeout(resolve, 200))
                await new Promise<void>((resolve) => view.write('', resolve))
                if (way === 'told') expect(told, 'this daemon says every size').toBe(resizes)
                if (oldDaemon) expect(told, '1.58.0 says none').toBe(0)

                const verdict = markerVerdict(logicalText(view), MARKERS)
                const alone = markerVerdict(await replayRecording(recording, 'anchored', 0, PTY_DAEMON_SCROLLBACK), MARKERS)
                saveMetrics(`t911-${oldDaemon ? '1.58.0' : way}-${name}`, {
                    resizes, whileAnswering: resizesWhileStreaming(recording),
                    missing: verdict.missing.length, broken: verdict.broken.length, doubled: verdict.dup.length,
                    oneMacAlone: { missing: alone.missing.length, broken: alone.broken.length, doubled: alone.dup.length }
                })
                if (way === 'told' || !OUTGROWS.has(name)) expect({ missing: verdict.missing, broken: verdict.broken }).toEqual({ missing: [], broken: [] })
                else expect({ missing: verdict.missing, broken: verdict.broken }).toEqual({ missing: alone.missing, broken: alone.broken })
                expect({ cols: view.cols, rows: view.rows }).toEqual(((e) => ({ cols: e.cols, rows: e.rows }))(recording.events.filter((e): e is Extract<typeof e, { cols: number }> => 'cols' in e).at(-1)!))
            } finally {
                view.dispose()
                mac.disconnect()
                host.disconnect()
                if (daemonPid) try { process.kill(daemonPid, 'SIGKILL') } catch { /* gone */ }
                fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
            }
        })
    }
}
