import { test, expect } from '@playwright/test'
import fs from 'fs'
import { spawn, type ChildProcess } from 'child_process'
import os from 'os'
import path from 'path'
import { mkdirSync, writeFileSync } from 'fs'
import { Terminal } from '@xterm/headless'
import { PtyDaemonClient, ptyDaemonPaths, DaemonPty } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { APP_ROOT } from './helpers'
import { loadRecording, logicalText, markerVerdict, Recording, replayRecording } from './marker-replay'
import { PTY_DAEMON_SCROLLBACK } from '../../src/main/ptyDaemon/protocol'

/**
 * T388 — T366's real Claude Code 2.1.337 recordings replayed through the terminal daemon's mirror (decision 0023).
 *
 * T366 replays the bytes into a headless xterm the way the renderer and main's mirror resize. With the daemon on, the
 * history the next app gets is the daemon's copy: its own mirror, its own screen-wipe guard (rendering invariant 8)
 * and its own resizeKeepingBottom (invariant 7). This drives that path for real: the built out/main/ptyDaemon.js
 * hosts a pty whose program plays a recording one chunk per keypress; the test sends each resize to the daemon at the
 * point the pty got it in the recording; then a second client (a "new app") attaches, and the snapshot it gets is
 * replayed into a fresh xterm of the snapshot's size and counted with T366's counter.
 *
 * Asserted: the daemon's copy misses or breaks only markers that a 2000-row mirror (without the guard) also misses when each resize lands
 * between the chunks it fell between (T366's anchored replay at PTY_DAEMON_SCROLLBACK) — none, except the earliest
 * markers of flap-both and flap-width, whose old-width copies outgrow 2000 rows (the app's mirror has the same
 * depth). compact-manual included: the guard is what keeps MARK-194~200 there (T368/T369).
 *
 * The chunks are sent as fast as the daemon passes them on, so a resize follows its chunk within a millisecond: the
 * daemon must apply it to its mirror after that chunk is parsed, not as soon as the message arrives. Duplicates are reported: a width change leaves a copy at the old width (Claude's,
 * invariant 7), as in T366. Numbers go to results/<METRICS_LABEL>/t388.json.
 */

const FIXTURES = path.join(__dirname, 'fixtures', 'claude-337-markers')
const MARKERS = 200
/** Diagnostic only: wait this long before each resize (lets the daemon's mirror parse what came before it). */
const SETTLE_MS = Number(process.env.T388_SETTLE_MS) || 0
/**
 * Busy processes beside the daemon while it plays. A long run once lost two more markers in flap-width; 30 of them
 * reproduced it (3 of 10 runs, old daemon), as the proof of the resize-order fix: T388_CPU_LOAD=30 --grep flap-width
 * --repeat-each=10. Not on by default (other sessions share the machine).
 */
const CPU_LOAD = Number(process.env.T388_CPU_LOAD) || 0
const RECORDINGS = ['width', 'height', 'burst', 'flap-height', 'flap-both', 'flap-width', 'compact-manual'] as const

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const entry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')

/** Plays chunk files 0..n-1 from a folder, one per byte read from the raw tty; exits after the last. */
const PLAYER = [
    "const fs = require('fs')",
    'const dir = process.argv[2]',
    "const total = Number(fs.readFileSync(dir + '/count', 'utf8'))",
    'let next = 0',
    // Raw input and no output processing: with OPOST the tty turned every \n of the recording into \r\n, so the
    // character count ran ahead of the chunks and a resize overtook the end of its chunk (lost markers in flap-height).
    "require('child_process').execSync('stty raw -echo -opost', { stdio: [0, 'ignore', 'ignore'] })",
    'process.stdin.resume()',
    "process.stdin.on('data', (d) => {",
    '  for (let i = 0; i < d.length && next < total; i++) {',
    "    fs.writeSync(1, fs.readFileSync(dir + '/' + next))",
    '    next++',
    '  }',
    "  if (next >= total) fs.writeFileSync(dir + '/played', 'yes')",
    '})',
    // Ready: the test waits for this file before the first keypress (raw mode must be on before it).
    "fs.writeFileSync(dir + '/ready', 'yes')"
].join('\n')

interface Row { recording: string; resizes: number; saves?: number; missing: number[]; broken: number[]; dup: number; fragments: number; snapshotBytes: number; cols: number; rows: number; reference?: { missing: number[]; broken: number[]; dup: number } }
const rows: Row[] = []

function waitFor(check: () => boolean, timeoutMs: number, what: string): Promise<void> {
    const deadline = Date.now() + timeoutMs
    return new Promise((resolve, reject) => {
        const tick = (): void => {
            if (check()) return resolve()
            if (Date.now() > deadline) return reject(new Error(`timed out waiting for ${what}`))
            setTimeout(tick, 5)
        }
        tick()
    })
}

async function playThroughDaemon(name: string, recording: Recording, work: string): Promise<Row> {
    const chunks = path.join(work, `${name}-chunks`)
    fs.mkdirSync(chunks, { recursive: true })
    const steps: Array<{ chunk: number; chars: number } | { cols: number; rows: number }> = []
    let n = 0
    for (const event of recording.events) {
        if ('d' in event) {
            fs.writeFileSync(path.join(chunks, String(n)), event.d, 'utf8')
            steps.push({ chunk: n++, chars: event.d.length })
        } else {
            steps.push({ cols: event.cols, rows: event.rows })
        }
    }
    fs.writeFileSync(path.join(chunks, 'count'), String(n))
    const player = path.join(work, 'player.js')
    fs.writeFileSync(player, PLAYER)

    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t388-'))
    const paths = ptyDaemonPaths(userData)
    const app = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
    let daemonPid = 0
    try {
        await app.ensure()
        daemonPid = app.daemon!.pid
        const p: DaemonPty = await app.spawn({
            id: name, file: process.execPath, args: [player, chunks], cwd: work,
            cols: recording.cols, rows: recording.rows, env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }
        })
        let received = 0
        // Each screen the guard saved added ESC[2J (4 characters) the recording does not have; without counting them the
        // wait below ended up to 4 × saves characters early and a resize overtook the end of its chunk (seen as lost
        // markers in flap-height that went away with a 100 ms pause — a test artifact, not the daemon).
        let added = 0
        p.onData((data) => { received += data.length })
        p.onScreenSaved = () => { added += 4 }
        await waitFor(() => fs.existsSync(path.join(chunks, 'ready')), 15_000, 'player ready')
        let expected = 0
        let resizes = 0
        for (const step of steps) {
            if ('chunk' in step) {
                expected += step.chars
                p.write('x')
                // The guard only ever adds (an ESC[2J before a wipe) or holds for SCREEN_WIPE_HOLD_MS: wait for at least
                // this many characters, so each resize lands between the chunks it fell between in the recording.
                await waitFor(() => received >= expected + added, 15_000, `chunk ${step.chunk} of ${name}`)
            } else {
                if (SETTLE_MS) await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
                p.resize(step.cols, step.rows)
                resizes++
            }
        }
        await waitFor(() => fs.existsSync(path.join(chunks, 'played')), 15_000, 'player done')
        // Past the guard's hold so nothing is still held back.
        await new Promise((resolve) => setTimeout(resolve, 200))

        // A second client: the next app attaching after a restart.
        const next = new PtyDaemonClient(paths, { execPath: electronBinary, entry })
        const taken = await next.attach(name)
        expect(taken, 'the daemon still holds the pty').not.toBeNull()
        const snapshot = taken!.attach
        const term = new Terminal({ cols: snapshot.cols, rows: snapshot.rows, scrollback: 10_000, scrollOnEraseInDisplay: true, allowProposedApi: true })
        await new Promise<void>((resolve) => term.write(snapshot.snapshot, resolve))
        const verdict = markerVerdict(logicalText(term), MARKERS)
        term.dispose()
        next.disconnect()
        return { recording: name, resizes, saves: added / 4, missing: verdict.missing, broken: verdict.broken, dup: verdict.dup.length, fragments: verdict.fragments, snapshotBytes: snapshot.snapshot.length, cols: snapshot.cols, rows: snapshot.rows }
    } finally {
        app.shutdown()
        await new Promise((resolve) => setTimeout(resolve, 300))
        if (daemonPid) {
            try {
                process.kill(daemonPid, 'SIGKILL')
            } catch { /* gone */ }
        }
        fs.rmSync(userData, { recursive: true, force: true })
    }
}

test.describe('T388 daemon mirror replay of the claude 2.1.337 marker recordings', () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t388-work-'))

    test.afterAll(() => {
        fs.rmSync(work, { recursive: true, force: true })
        const label = process.env.METRICS_LABEL || 'current'
        const dir = path.join(__dirname, 'results', label)
        mkdirSync(dir, { recursive: true })
        writeFileSync(path.join(dir, 't388.json'), JSON.stringify(rows, null, 2))
    })

    for (const name of RECORDINGS) {
        test(`${name}: the history a new app gets from the daemon holds every marker whole`, async () => {
            const recording = loadRecording(path.join(FIXTURES, `${name}.jsonl.gz`))
            const burners: ChildProcess[] = []
            for (let i = 0; i < CPU_LOAD; i++) burners.push(spawn(process.execPath, ['-e', 'for (;;) {}'], { stdio: 'ignore' }))
            let row: Row
            try {
                row = await playThroughDaemon(name, recording, work)
            } finally {
                for (const burner of burners) burner.kill('SIGKILL')
            }
            // What a mirror of the same depth gets when every resize lands exactly between the chunks it fell between
            // (T366's anchored replay): the flap recordings outgrow 2000 rows with Claude's old-width copies and lose
            // their earliest markers there too — the app's own mirror (MIRROR_SCROLLBACK) has the same depth.
            const reference = markerVerdict(await replayRecording(recording, 'anchored', 0, PTY_DAEMON_SCROLLBACK), MARKERS)
            row.reference = { missing: reference.missing, broken: reference.broken, dup: reference.dup.length }
            rows.push(row)
            test.info().annotations.push({ type: 't388', description: JSON.stringify(row) })
            // The reference has no screen-wipe guard: compact-manual loses MARK-194~200 there and must not here (T368).
            const lostByReference = new Set(name === 'compact-manual' ? [] : [...reference.missing, ...reference.broken])
            const lostHere = [...row.missing, ...row.broken].filter((n) => !lostByReference.has(n))
            expect(lostHere, 'the daemon\'s copy loses nothing a mirror of its depth keeps').toEqual([])
            // And no less either: a resize applied before the output ahead of it was parsed made the count drift both
            // ways (14 or 18 lost against the reference's 16 in flap-width under T388_CPU_LOAD=30). Not compact-manual,
            // where the guard keeps on purpose what the reference loses.
            if (name !== 'compact-manual') {
                expect({ missing: row.missing, broken: row.broken }, 'the same markers as a mirror of its depth').toEqual({ missing: reference.missing, broken: reference.broken })
            }
            if (!['flap-both', 'flap-width'].includes(name)) expect({ missing: row.missing, broken: row.broken }, 'nothing lost').toEqual({ missing: [], broken: [] })
        })
    }
})
