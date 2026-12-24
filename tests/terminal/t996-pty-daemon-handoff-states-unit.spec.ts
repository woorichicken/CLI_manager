import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { commandTransport } from '../../src/main/ptyDaemon/remoteTransport'
import { APP_ROOT } from './helpers'
import { Bench, Seen, alive, breaks, daemonEntry, descriptors, electronBinary, numbers, shell, sleep, until } from './fixtures/daemon-handoff'

/** T996, second part — what only the daemon's memory held crosses the handoff, and the company it may be in. */

let bench: Bench
test.beforeEach(() => {
    bench = new Bench()
})
test.afterEach(() => bench.end())

/** `open`: terminals of an app that did not ask for the handoff — its keys are refused until it is attached again. */
async function updated(paths: ReturnType<typeof ptyDaemonPaths>, version: string, ...open: Seen[]): Promise<PtyDaemonClient> {
    const before = open.map((s) => s.snapshots)
    const app = await bench.update(paths, version)
    expect(app.handoffProblem).toBeNull()
    await until(() => open.every((s, i) => s.snapshots > before[i]))
    return app
}

test('input the program has not taken yet arrives whole and once', async () => {
    const { client, paths } = await bench.daemon()
    const folder = bench.folder('input')
    const [go, got] = [path.join(folder, 'go'), path.join(folder, 'got')]
    const reader = new Seen(await client.spawn(shell('reader', `stty -echo; echo ready; while [ ! -e '${go}' ]; do sleep 0.05; done; cat > '${got}'; exit 5`)))
    await reader.shows('ready')
    // Far past what the kernel queues for a terminal nobody reads: the rest waits in the daemon.
    const text = Array.from({ length: 3_000 }, (_, i) => `줄 ${i} ${'x'.repeat(i % 40)}`).join('\r') + '\r'
    for (let i = 0; i < text.length; i += 997) reader.pty.write(text.slice(i, i + 997))
    for (const version of ['2.0.0', '3.0.0']) {
        await updated(paths, version, reader)
        reader.pty.write(`after ${version}\r`)
    }
    fs.writeFileSync(go, '')
    const wanted = text.replace(/\r/g, '\n') + 'after 2.0.0\nafter 3.0.0\n'
    const read = (): string => (fs.existsSync(got) ? fs.readFileSync(got, 'utf8') : '')
    await until(() => read() === wanted, 15_000).catch(() => {
        const has = read()
        let at = 0
        while (at < wanted.length && has[at] === wanted[at]) at++
        throw new Error(`${has.length} of ${wanted.length} characters; the first difference at ${at}: ${JSON.stringify(has.slice(at - 20, at + 60))} for ${JSON.stringify(wanted.slice(at - 20, at + 60))}`)
    })
    reader.pty.write('\x04')
    await until(() => reader.exit !== null)
    expect(reader.exit).toEqual({ exitCode: 5 })
})

test('a character and a colour cut in half by the handoff come out whole, and the title stays', async () => {
    const { client, paths } = await bench.daemon()
    const han = [...Buffer.from('한')].map((b) => `\\${b.toString(8).padStart(3, '0')}`)
    const script = `stty -echo; printf '\\033]0;my title\\007A${han[0]}'; read a; printf '${han[1]}${han[2]}B\\033[3'; read a; printf '1mRED\\033[0m.'; read a; exit 3`
    const cut = new Seen(await client.spawn(shell('cut', script)))
    await cut.shows('A')
    await sleep(100)
    await updated(paths, '2.0.0', cut)
    cut.pty.write('\r')
    await cut.shows('한B')
    await sleep(100)
    await updated(paths, '3.0.0', cut)
    cut.pty.write('\r')
    await cut.shows('RED')
    const look = (await bench.client(paths, undefined).attach('cut'))!.attach
    // eslint-disable-next-line no-control-regex
    expect(look.snapshot.replace(/\x1b\[[0-9;]*H/g, '')).toMatch(/A한B\x1b\[31mRED\x1b\[0m\./)
    expect(look.title).toBe('my title')
    // What an app that lays the snapshot down and goes on with the output has seen.
    // eslint-disable-next-line no-control-regex
    expect(cut.text).toMatch(/\x1b\[31mRED/)
    cut.pty.write('\r')
    await until(() => cut.exit !== null)
    expect(cut.exit).toEqual({ exitCode: 3 })
})

test('a program without its terminal, one that ignores the hangup, one that ended unheard: each is still followed', async () => {
    const { client, paths, pid } = await bench.daemon()
    const folder = bench.folder('marks')
    const release = path.join(folder, 'release')
    const wait = `while [ ! -e '${release}' ]; do sleep 0.05; done`
    const closed = new Seen(await client.spawn(shell('closed', `exec <&- >&- 2>&-; ${wait}; exit 9`)))
    const stubborn = await client.spawn(shell('stubborn', `trap '' HUP; echo up; ${wait}; exit 4`))
    const other = await bench.raw(paths)
    await sleep(200)
    stubborn.kill()
    // Ended with no app to hear it: a tombstone.
    other.send({ t: 'spawn', rid: 700, ...shell('unheard', 'sleep 0.3; echo last words; exit 6'), gen: 'unheard1' })
    await until(() => other.lines.some((l) => l.rid === 700))
    other.socket.destroy()
    await sleep(700)

    for (const version of ['2.0.0', '3.0.0']) await updated(paths, version)
    const app = bench.client(paths, undefined)
    const rows = (await app.list())!
    expect(rows.map((r) => [r.id, r.exited?.exitCode ?? null]).sort()).toEqual([['closed', null], ['unheard', 6]])
    const tomb = (await app.attach('unheard'))!.attach
    expect(tomb.exited).toMatchObject({ exitCode: 6 })
    expect(tomb.snapshot).toContain('last words')
    expect(alive(stubborn.pid)).toBe(true)
    fs.writeFileSync(release, '')
    await until(() => closed.exit !== null)
    expect(closed.exit).toEqual({ exitCode: 9 })
    await until(() => !alive(stubborn.pid))
    // Reaped, not left as a zombie of the daemon.
    expect(execFileSync('/bin/sh', ['-c', `ps -axo ppid=,stat= | awk '$1==${pid} && $2 ~ /Z/' | wc -l`]).toString().trim()).toBe('0')
})

test('ten handoffs with no terminal, then with thirty full ones: nothing piles up', async () => {
    const { client, paths, pid } = await bench.daemon('0.0.0')
    client.disconnect()
    const step = async (version: string): Promise<number> => {
        const app = await updated(paths, version)
        app.disconnect()
        return bench.stoppedMs(paths)
    }
    const empty: number[] = []
    empty.push(await step('1.0.0'))
    const start = descriptors(pid)
    for (let i = 2; i <= 5; i++) empty.push(await step(`${i}.0.0`))
    expect(descriptors(pid)).toEqual(start)
    expect(start.ptmx).toBe(0)

    const TERMINALS = 30
    const filler = bench.client(paths, undefined)
    const shells = await Promise.all(
        Array.from({ length: TERMINALS }, async (_, i) =>
            new Seen(await filler.spawn(shell(`t${i}`, `i=0; while [ $i -lt 2100 ]; do i=$((i+1)); echo "n$i 한글 ${'.'.repeat(60)}"; done; while read x; do echo "heard $x by $$"; done; exit ${i + 1}`)))
        )
    )
    await Promise.all(shells.map((s) => s.shows('n2100 한글', 30_000)))
    const full: number[] = []
    full.push(await step('6.0.0'))
    const loaded = descriptors(pid)
    expect(loaded.ptmx).toBe(TERMINALS)
    for (let i = 7; i <= 10; i++) full.push(await step(`${i}.0.0`))
    expect(descriptors(pid)).toEqual(loaded)
    await until(() => shells.every((s) => s.snapshots > 0 && filler.isAttached(s.pty)))
    for (const [i, s] of shells.entries()) {
        s.pty.write(`q${i}\r`)
        await s.shows(`heard q${i} by ${s.pty.pid}`)
        expect(breaks(numbers(s.text))).toEqual([])
        s.pty.write('\x04')
    }
    await until(() => shells.every((s) => s.exit !== null))
    expect(shells.map((s) => s.exit!.exitCode)).toEqual(shells.map((_, i) => i + 1))
    await until(() => descriptors(pid).ptmx === 0)
    console.log(`stopped, no terminals: ${empty.join(' ')} ms · ${TERMINALS} terminals of 2,000 lines: ${full.join(' ')} ms`)
})

test('another Mac on the bridge keeps its session and its size; it cannot ask for a handoff itself', async () => {
    const { client, paths } = await bench.daemon()
    // ssh takes a while to come back: this Mac's app is attached again before the other Mac's is.
    const slowly = path.join(bench.folder('ssh'), 'slowly')
    const inner = commandTransport(
        'sh',
        ['-c', '[ -e "$3" ] && sleep 0.8; ELECTRON_RUN_AS_NODE=1 exec "$0" "$1" --user-data "$2"', electronBinary, path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js'), path.dirname(paths.dir), slowly],
        'fake-host',
        { ...process.env, HOME: bench.folder('home'), SHELL: '/bin/sh' }
    )
    const mac = new PtyDaemonClient(ptyDaemonPaths(bench.folder('unused')), { execPath: '/nonexistent', entry: '/nonexistent', appVersion: '9.0.0' }, { transport: inner })
    try {
        const far = new Seen(await mac.spawn({ ...shell('far', 'while read x; do case $x in size) stty size;; end) exit 11;; *) echo "heard $x by $$";; esac; done', { cols: 91, rows: 27 }), meta: { from: 'MacBook' } }))
        const here = new Seen((await client.attach('far'))!.pty)
        here.pty.confirmAttached()
        // This Mac asks for its own size: it waits while the other Mac watches, across the handoff too.
        here.pty.resize(120, 40)
        await sleep(100)
        expect(mac.daemonVersion).toBe('1.0.0')
        const { generation } = client.daemon!
        fs.writeFileSync(slowly, '')
        await updated(paths, '2.0.0')
        await until(() => here.snapshots === 1)
        expect(far.snapshots).toBe(0)
        await until(() => far.snapshots === 1 && here.snapshots === 1, 15_000)
        expect(mac.daemon?.generation).toBe(generation)
        far.pty.write('size\r')
        await far.shows('27 91')
        far.pty.write('from-afar\r')
        await far.shows(`heard from-afar by ${far.pty.pid}`)
        await here.shows(`heard from-afar by ${far.pty.pid}`)
        const socket = (mac as unknown as { request(m: object): Promise<unknown> }).request.bind(mac)
        expect(await socket({ t: 'handoff-check', rid: 0, execPath: electronBinary, entry: daemonEntry, appVersion: '3.0.0' })).toMatchObject({ ok: false, error: 'not_allowed' })
        expect(await socket({ t: 'handoff', rid: 0 })).toMatchObject({ ok: false, error: 'not_allowed' })
        far.pty.write('end\r')
        await until(() => far.exit !== null && here.exit !== null)
        expect([far.exit, here.exit]).toEqual([{ exitCode: 11 }, { exitCode: 11 }])
    } finally {
        mac.disconnect()
    }
})

/**
 * The release before the handoff on either side. T996_OLD=<folder> holds its sources (`git archive v1.60.0 src`) with
 * node_modules beside them; esbuild makes its daemon and its client there. Not in CI: the tag is not in its checkout.
 */
test.describe('with the release before it', () => {
    const old = process.env.T996_OLD ?? ''
    test.skip(!old, 'T996_OLD is not set')

    const oldDaemon = path.join(old, 'built/ptyDaemonEntry.js')
    test.beforeAll(() => {
        const esbuild = path.join(APP_ROOT, 'node_modules/.pnpm/node_modules/.bin/esbuild')
        execFileSync(esbuild, ['src/main/ptyDaemon/ptyDaemonEntry.ts', 'src/main/ptyDaemon/PtyDaemonClient.ts', '--bundle', '--platform=node', '--external:node-pty', '--outdir=built', '--entry-names=[name]', '--log-level=error'], { cwd: old })
    })
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const OldClient = (): typeof PtyDaemonClient => require(path.join(old, 'built/PtyDaemonClient.js')).PtyDaemonClient

    test('an old daemon is not asked, and serves the new app as before', async () => {
        const { client, paths } = await bench.daemon('1.60.0', {}, oldDaemon)
        const sh = await client.spawn(shell('sh', 'while read x; do echo "heard $x by $$"; done'))
        const app = bench.client(paths, '2.0.0')
        const seen = new Seen((await app.attach('sh'))!.pty)
        seen.pty.confirmAttached()
        await sleep(1_000)
        seen.pty.write('hi\r')
        await seen.shows(`heard hi by ${sh.pid}`)
        expect([app.daemonVersion, app.handoffProblem, seen.snapshots]).toEqual([null, null, 0])
        expect(app.features).not.toContain('handoff')
        expect(bench.log(paths)).not.toContain('handoff')
    })

    test('an old app works on a new daemon, also one that changed its code under it', async () => {
        const { client, paths } = await bench.daemon('1.0.0')
        const app = new (OldClient())(paths, { execPath: electronBinary, entry: daemonEntry, appVersion: '1.60.0' })
        try {
            const sh = new Seen(await app.spawn(shell('sh', 'while read x; do echo "heard $x by $$"; done; exit 8')) as never)
            sh.pty.write('one\r')
            await sh.shows(`heard one by ${sh.pty.pid}`)
            await updated(paths, '2.0.0', sh)
            sh.pty.write('two\r')
            await sh.shows(`heard two by ${sh.pty.pid}`)
            expect(app.daemonAlive()).toBe(true)
            sh.pty.write('\x04')
            await until(() => sh.exit !== null)
            expect(sh.exit).toEqual({ exitCode: 8 })
        } finally {
            app.disconnect()
            client.disconnect()
        }
    })

    test('going back to that release is refused: its code would end the shells', async () => {
        const { client, paths } = await bench.daemon('2.0.0')
        const sh = new Seen(await client.spawn(shell('sh', 'while read x; do echo "heard $x by $$"; done')))
        const app = await bench.update(paths, '1.60.0', oldDaemon)
        expect(app.handoffProblem).toMatch(/failed its rehearsal \(exit 0\)/)
        sh.pty.write('still\r')
        await sh.shows(`heard still by ${sh.pty.pid}`)
        expect(sh.snapshots).toBe(0)
    })
})

/** T996_APP=<a packaged CLI Manager.app> (`electron-builder --mac dir`): its executable and app.asar instead of the build in out/. */
test.describe('in a packaged app', () => {
    const packaged = process.env.T996_APP ?? ''
    test.skip(!packaged, 'T996_APP is not set')

    test('the bundle is replaced under the running daemon, as an update does: it goes on in the new one', async () => {
        const place = bench.folder('applications')
        const installed = path.join(place, 'CLI Manager.app')
        const copyTo = (to: string): void => {
            execFileSync('/bin/cp', ['-Rc', packaged, to])
        }
        copyTo(installed)
        const execPath = path.join(installed, 'Contents/MacOS/CLI Manager')
        const entry = path.join(installed, 'Contents/Resources/app.asar/out/main/ptyDaemon.js')
        const { client, paths, pid } = await bench.daemon('1.0.0', {}, entry, undefined, execPath)
        const sh = new Seen(await client.spawn(shell('sh', 'while read x; do echo "heard $x by $$"; done; exit 12')))
        for (const version of ['2.0.0', '3.0.0']) {
            const next = path.join(place, 'next.app')
            const parked = path.join(place, 'parked.app')
            copyTo(next)
            fs.renameSync(installed, parked)
            fs.renameSync(next, installed)
            fs.rmSync(parked, { recursive: true })
            const before = sh.snapshots
            const app = await bench.update(paths, version, entry, execPath)
            expect(app.handoffProblem).toBeNull()
            await until(() => sh.snapshots > before)
            sh.pty.write(`${version}\r`)
            await sh.shows(`heard ${version} by ${sh.pty.pid}`)
            // node-pty starts it with the helper beside it: the new bundle's.
            const fresh = new Seen(await app.spawn(shell(`new-${version}`, 'echo fresh; exit 1')))
            await until(() => fresh.exit !== null)
            expect(fresh.text).toContain('fresh')
            console.log(`packaged, just replaced: ${/rehearsal passed in \d+ms/.exec(bench.log(paths).split(`handoff to ${version}`)[1])?.[0]}, stopped ${bench.stoppedMs(paths)} ms`)
        }
        expect(client.daemon?.pid).toBe(pid)
        sh.pty.write('\x04')
        await until(() => sh.exit !== null)
        expect(sh.exit).toEqual({ exitCode: 12 })
    })
})
