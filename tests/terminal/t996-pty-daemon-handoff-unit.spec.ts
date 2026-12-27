import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { Bench, Seen, alive, breaks, daemonEntry, descriptors, electronBinary, entryWith, numbers, shell, sleep, startedAt, until } from './fixtures/daemon-handoff'

/**
 * T996 — the terminal daemon changes to newer code in place (decision 0023, stage 2): the real daemon (out/main/ptyDaemon.js)
 * and the real client, no app. The «new version» is the same build under another version number unless a test says so.
 */

let bench: Bench
test.beforeEach(() => {
    bench = new Bench()
})
test.afterEach(() => bench.end())

const interactive = 'v=kept; while read x; do case $x in size) stty size;; end) exit 42;; *) echo "heard $x by $$ $v";; esac; done'

/** Lines as fast as they go, until the file is there; then the last number and an exit code of its own. */
const counting = (stop: string): string => `i=0; while [ ! -e '${stop}' ]; do i=$((i+1)); echo "n$i 한글"; done; echo "last $i"; exit 7`

test('three handoffs in a row: the shell, its output, input, size and exit code go on, and the daemon is the same one', async () => {
    const { client, paths, pid } = await bench.daemon('1.0.0')
    const sh = await client.spawn(shell('sh', interactive))
    const stop = path.join(bench.folder('stop'), 'now')
    await client.spawn(shell('count', counting(stop)))
    const before = {
        identity: JSON.parse(fs.readFileSync(path.join(paths.dir, 'daemon.identity'), 'utf8')),
        pidFile: fs.readFileSync(path.join(paths.dir, 'daemon.pid'), 'utf8'),
        token: fs.readFileSync(paths.token, 'utf8'),
        generation: client.daemon!.generation,
        started: startedAt(pid)
    }
    client.disconnect()

    for (const version of ['2.0.0', '3.0.0', '4.0.0']) {
        const app = bench.client(paths, version)
        const seen = await Promise.all(['sh', 'count'].map(async (id) => {
            const taken = (await app.attach(id))!
            const s = new Seen(taken.pty)
            s.text = taken.attach.snapshot
            taken.pty.confirmAttached()
            return s
        }))
        await until(() => app.daemonVersion === version || app.handoffProblem !== null, 45_000)
        expect(app.handoffProblem).toBeNull()
        await until(() => seen.every((s) => s.snapshots === 1), 5_000, 'not attached again')
        expect(seen[0].pty.pid).toBe(sh.pid)
        seen[0].pty.write(`v${version}\r`)
        await seen[0].shows(`heard v${version} by ${sh.pid} kept`)
        seen[0].pty.resize(100 + Number(version[0]), 30)
        await sleep(50)
        seen[0].pty.write('size\r')
        await seen[0].shows(`30 ${100 + Number(version[0])}`)
        await sleep(100)
        expect(breaks(numbers(seen[1].text)), `the counter's lines on ${version}`).toEqual([])
        expect(app.daemon).toEqual({ pid, generation: before.generation })
        expect(app.daemonAlive()).toBe(true)
        expect(app.running()?.version).toBe(version)
        if (version === '4.0.0') {
            fs.writeFileSync(stop, '')
            await until(() => seen[1].exit !== null, 30_000)
            expect(seen[1].exit).toEqual({ exitCode: 7 })
            const last = Number(/last (\d+)/.exec(seen[1].text)![1])
            expect(last).toBeGreaterThan(10_000)
            expect(numbers(seen[1].text).at(-1)).toBe(last)
            expect(breaks(numbers(seen[1].text))).toEqual([])
            seen[0].pty.write('end\r')
            await until(() => seen[0].exit !== null)
            expect(seen[0].exit).toEqual({ exitCode: 42 })
        }
        app.disconnect()
    }
    expect(startedAt(pid)).toBe(before.started)
    expect(JSON.parse(fs.readFileSync(path.join(paths.dir, 'daemon.identity'), 'utf8'))).toEqual({ ...before.identity, appVersion: '4.0.0' })
    expect(fs.readFileSync(path.join(paths.dir, 'daemon.pid'), 'utf8')).toBe(before.pidFile)
    expect(fs.readFileSync(paths.token, 'utf8')).toBe(before.token)
    expect(fs.readdirSync(paths.dir).filter((f) => f.startsWith('handoff'))).toEqual([])
})

test('new code that throws as it starts, a missing executable and code from before the handoff are refused; the shells go on', async () => {
    const { client, paths, pid } = await bench.daemon('1.0.0')
    const sh = new Seen(await client.spawn(shell('sh', interactive)))
    const folder = bench.folder('code')
    const builds: Array<[string, string, string | undefined, RegExp]> = [
        ['2.0.0', entryWith(folder, 'broken', `throw new Error('broken on purpose')`), undefined, /failed its rehearsal \(exit 1\)/],
        ['3.0.0', daemonEntry, '/nowhere/CLI Manager', /ENOENT/],
        // What a build without the handoff does in a rehearsal: finds the daemon on its socket and ends with 0.
        ['4.0.0', entryWith(folder, 'older', 'process.exit(0)'), undefined, /failed its rehearsal \(exit 0\)/]
    ]
    for (const [version, entry, execPath, why] of builds) {
        const app = await bench.update(paths, version, entry, execPath)
        expect(app.handoffProblem).toMatch(why)
        expect(app.daemonVersion).toBe('1.0.0')
        app.disconnect()
        sh.pty.write(`${version}\r`)
        await sh.shows(`heard ${version} by ${sh.pty.pid} kept`)
    }
    expect(alive(pid)).toBe(true)
    expect(sh.snapshots, 'its connection never dropped').toBe(0)
    expect(bench.log(paths)).not.toContain('stopped for')
    const after = await bench.update(paths, '5.0.0')
    expect(after.handoffProblem).toBeNull()
    expect(sh.snapshots, 'nor does it for the handoff').toBe(0)
    sh.pty.write('end\r')
    await until(() => sh.exit !== null)
    expect(sh.exit).toEqual({ exitCode: 42 })
})

test('a handoff that fails after everything stopped starts reading again, and what was typed meanwhile arrives', async () => {
    const { client, paths } = await bench.daemon('1.0.0')
    const sh = new Seen(await client.spawn(shell('sh', interactive)))
    const stop = path.join(bench.folder('stop'), 'now')
    const count = new Seen(await client.spawn(shell('count', counting(stop))))
    // An executable that passes the check and cannot be run after it, with nothing about the file itself changed.
    const wrapper = path.join(bench.folder('exe'), 'app')
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec '${electronBinary}' "$@"\n`, { mode: 0o755 })
    const raw = await bench.raw(paths)
    const target = { execPath: wrapper, entry: daemonEntry, appVersion: '2.0.0' }

    expect(await raw.ask({ t: 'handoff' })).toMatchObject({ ok: false, error: 'not checked' })
    expect(await raw.ask({ t: 'handoff-check', ...target })).toMatchObject({ ok: true })
    fs.chmodSync(wrapper, 0o644)
    const refused = raw.ask({ t: 'handoff' })
    sh.pty.write('during\r')
    expect(await refused).toMatchObject({ ok: false, error: expect.stringContaining('errno 13') })
    await sh.shows(`heard during by ${sh.pty.pid} kept`)

    fs.chmodSync(wrapper, 0o755)
    expect(await raw.ask({ t: 'handoff-check', ...target })).toMatchObject({ ok: true })
    fs.chmodSync(paths.dir, 0o500)
    expect(await raw.ask({ t: 'handoff' })).toMatchObject({ ok: false, error: expect.stringContaining('EACCES') })
    fs.chmodSync(paths.dir, 0o700)

    expect(await raw.ask({ t: 'handoff-check', ...target })).toMatchObject({ ok: true })
    fs.appendFileSync(wrapper, '# updated again\n')
    expect(await raw.ask({ t: 'handoff' })).toMatchObject({ ok: false, error: 'the new build changed after its check' })

    fs.writeFileSync(stop, '')
    await until(() => count.exit !== null, 30_000)
    expect(count.exit).toEqual({ exitCode: 7 })
    expect(count.snapshots).toBe(0)
    const seen = numbers(count.text)
    expect(seen.length).toBe(Number(/last (\d+)/.exec(count.text)![1]))
    expect(breaks(seen)).toEqual([])
    expect(fs.readdirSync(paths.dir).filter((f) => f.startsWith('handoff'))).toEqual([])
})

test('a hangup up to the exec, just after it and once the new code runs ends nothing; SIGTERM still ends both', async () => {
    const { client, paths, pid } = await bench.daemon('1.0.0')
    const sh = new Seen(await client.spawn(shell('sh', interactive)))
    const storm = async (until: () => boolean): Promise<number> => {
        let sent = 0
        while (!until()) {
            process.kill(pid, 'SIGHUP')
            sent++
            await sleep(1)
        }
        return sent
    }
    // Not covered: about 30 ms between Node resetting its signals and the daemon's first line (surviveHangup.ts).
    const IGNORED_AFTER_EXEC_MS = 8
    for (const version of ['2.0.0', '3.0.0', '4.0.0']) {
        const raw = await bench.raw(paths)
        const check = raw.ask({ t: 'handoff-check', execPath: electronBinary, entry: daemonEntry, appVersion: version })
        await storm(() => raw.lines.some((l) => l.t === 'reply'))
        expect(await check).toMatchObject({ ok: true })
        void raw.ask({ t: 'handoff' })
        expect(await storm(() => raw.socket.destroyed)).toBeGreaterThan(0)
        const exec = Date.now()
        await storm(() => Date.now() - exec > IGNORED_AFTER_EXEC_MS)
        await until(() => bench.log(paths).includes(`took over as ${version}`))
        const took = Date.now()
        await storm(() => Date.now() - took > 100)
    }
    sh.pty.write('hup\r')
    await sh.shows(`heard hup by ${sh.pty.pid} kept`)
    process.kill(pid, 'SIGTERM')
    await until(() => !alive(pid) && !alive(sh.pty.pid))
})

test('an app that does not read loses no line the scrollback still holds', async () => {
    const { client, paths } = await bench.daemon('1.0.0')
    const slow = await bench.raw(paths)
    const lines = 30_000
    // Once the slow client stops reading, the daemon stops reading the shell: the rest waits in the program.
    slow.send({ t: 'spawn', rid: 900, ...shell('count', `read go; i=0; while [ $i -lt ${lines} ]; do echo "n$i 한글"; i=$((i+1)); done; read bye; exit 7`), gen: 'slow1' })
    await until(() => slow.lines.some((l) => l.rid === 900))
    slow.socket.pause()
    slow.send({ t: 'input', id: 'count', data: 'go\r' })
    await sleep(600)
    const app = await bench.update(paths, '2.0.0')
    expect(app.handoffProblem).toBeNull()
    const taken = (await app.attach('count'))!
    const seen = new Seen(taken.pty)
    seen.text = taken.attach.snapshot
    taken.pty.confirmAttached()
    await seen.shows(`n${lines - 1} 한글`, 30_000)
    const shown = numbers(seen.text)
    expect(breaks(shown)).toEqual([])
    expect(shown.length).toBeGreaterThan(1_900)
    seen.pty.write('bye\r')
    await until(() => seen.exit !== null)
    expect(seen.exit).toEqual({ exitCode: 7 })
    client.disconnect()
})

test('shells that end around the handoff: every exit code and last word is heard', async () => {
    const ROUNDS = 8
    const EACH = 40
    const { client, paths } = await bench.daemon('0.0.0')
    const all: Array<{ code: number; seen: Seen }> = []
    let app = client
    for (let round = 1; round <= ROUNDS; round++) {
        // Spread over the check, the quiet wait and the exec that follow the next app's connection.
        for (let i = 0; i < EACH; i++) {
            const code = 1 + (i % 100)
            all.push({ code, seen: new Seen(await app.spawn(shell(`r${round}-${i}`, `sleep ${(0.05 + (i * 0.7) / EACH).toFixed(3)}; echo "bye-${round}-${i}"; exit ${code}`))) })
        }
        const next = await bench.update(paths, `${round}.0.0`)
        expect(next.handoffProblem).toBeNull()
        next.disconnect()
        await until(() => all.every((a) => a.seen.exit !== null), 15_000, `not heard: ${all.filter((a) => !a.seen.exit).map((a) => a.seen.pty.id)}\n${bench.log(paths).slice(-1500)}`)
        app = client
    }
    const wrong = all.filter((a) => a.seen.exit!.exitCode !== a.code).map((a) => [a.seen.pty.id, a.code, a.seen.exit])
    expect(wrong).toEqual([])
    const silent = all.filter((a) => !a.seen.text.includes(`bye-${a.seen.pty.id.slice(1)}`)).map((a) => [a.seen.pty.id, a.seen.text])
    expect(silent).toEqual([])
    // Ended on both sides of the handoffs: otherwise this proves little.
    const crossed = [...bench.log(paths).matchAll(/took over as \S+: (\d+) of/g)].reduce((n, m) => n + Number(m[1]), 0)
    expect(crossed).toBeGreaterThan(ROUNDS)
    expect(crossed).toBeLessThan(ROUNDS * EACH)
})

test('programs killed while the daemon is stopped for the exec: how each ended is still heard', async () => {
    const { client, paths } = await bench.daemon('1.0.0')
    const sleepers = await Promise.all(Array.from({ length: 60 }, async (_, i) => new Seen(await client.spawn({ ...shell(`s${i}`, ''), file: '/bin/sleep', args: ['600'] }))))
    const raw = await bench.raw(paths)
    expect(await raw.ask({ t: 'handoff-check', execPath: electronBinary, entry: daemonEntry, appVersion: '2.0.0' })).toMatchObject({ ok: true })
    const gone = raw.ask({ t: 'handoff' })
    // Its last line before the exec. From here on its loop does not run again: only the new code can hear of these.
    while (!bench.log(paths).includes('so far')) await new Promise((resolve) => setImmediate(resolve))
    for (const s of sleepers) process.kill(s.pty.pid, 'SIGTERM')
    expect(await gone).toEqual({ gone: true })
    await until(() => sleepers.every((s) => s.exit !== null))
    expect(sleepers.filter((s) => s.exit!.signal !== 15).map((s) => [s.pty.id, s.exit])).toEqual([])
})

test('«Terminate All» while the daemon changes its code ends every shell; keys kept meanwhile come first and in order', async () => {
    const { client, paths, pid } = await bench.daemon('1.0.0')
    const sh = await client.spawn(shell('sh', interactive))
    client.disconnect()
    const app = bench.client(paths, '2.0.0')
    const seen = new Seen((await app.attach('sh'))!.pty)
    seen.pty.confirmAttached()
    await until(() => app.keepsInput, 45_000)
    for (const key of ['a', 'b', 'c']) seen.pty.write(`${key}\r`)
    await until(() => seen.snapshots === 1)
    await seen.shows('heard c')
    expect([...seen.text.matchAll(/heard (\w) by/g)].map((m) => m[1])).toEqual(['a', 'b', 'c'])
    expect(alive(sh.pid)).toBe(true)

    const next = bench.client(paths, '3.0.0')
    await next.list()
    await until(() => next.keepsInput, 45_000)
    await next.shutdown()
    await until(() => !alive(sh.pid) && !alive(pid), 5_000)
})

test('new code that passes the rehearsal and dies in the real start: the shells are lost, the app hears it and goes on', async () => {
    const { client, paths, pid } = await bench.daemon('1.0.0')
    const sh = new Seen(await client.spawn(shell('sh', interactive)))
    const dies = entryWith(bench.folder('code'), 'dies', 'if (process.env.CLIMANAGER_PTY_DAEMON_HANDOFF) process.exit(1)')
    const app = bench.client(paths, '2.0.0', dies)
    await app.list()
    await until(() => sh.exit !== null, 45_000)
    expect(sh.exit).toEqual({ exitCode: -1, hostLost: true })
    await until(() => !alive(pid) && !alive(sh.pty.pid))
    // It would ask the next daemon for the same.
    app.disconnect()
    await client.ensure()
    bench.own.add(client.daemon!.pid)
    const again = new Seen(await client.spawn(shell('sh', interactive)))
    again.pty.write('new\r')
    await again.shows(`heard new by ${again.pty.pid} kept`)
    expect(fs.readdirSync(paths.dir).filter((f) => f.startsWith('handoff'))).toEqual([])
})
