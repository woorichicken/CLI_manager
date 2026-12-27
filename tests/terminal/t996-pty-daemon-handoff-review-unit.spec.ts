import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { Terminal } from '@xterm/headless'
import { OpenEscape } from '../../src/main/ptyDaemon/handoff'
import { PtyDaemonClient, handsOverFrom, ptyDaemonPaths, type PtyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { Bench, Seen, alive, daemonEntry, electronBinary, entryWith, shell, sleep, slowStart, until, type Raw } from './fixtures/daemon-handoff'
import { REPO_ROOT } from './helpers'

/** T996 — the ways a handoff could still lose shells, start the wrong build or stay stuck, from its first review. */

let bench: Bench
test.beforeEach(() => {
    bench = new Bench()
})
test.afterEach(() => bench.end())

const echoing = 'while read x; do echo "heard $x by $$"; done'
const states = (paths: PtyDaemonPaths): string[] => fs.readdirSync(paths.dir).filter((f) => f.startsWith('handoff'))
const target = (appVersion: string, entry = daemonEntry): { execPath: string; entry: string; appVersion: string } => ({ execPath: electronBinary, entry, appVersion })

/** Sends `handoff` and runs `then` the moment the state file is there: after the terminals are written out, before the exec. */
async function whileWritingState(raw: Raw, paths: PtyDaemonPaths, pid: number, then: () => void): Promise<any> {
    const file = path.join(paths.dir, `handoff-${pid}.json`)
    const answer = raw.ask({ t: 'handoff' })
    await new Promise<void>((resolve) => raw.socket.write('', () => resolve()))
    const from = Date.now()
    while (!fs.existsSync(file)) if (Date.now() - from > 5_000) throw new Error('no state file')
    then()
    return answer
}

/** Enough text that the state takes a while to write, so what happens meanwhile is seen. */
async function fill(client: PtyDaemonClient): Promise<Seen[]> {
    const full = await Promise.all(
        Array.from({ length: 8 }, async (_, i) => new Seen(await client.spawn(shell(`full-${i}`, `jot -b "$(jot -b x -s '' 180)" 2100; echo filled; ${echoing}`, { cols: 200, rows: 40 }))))
    )
    await Promise.all(full.map((s) => s.shows('filled', 20_000)))
    return full
}

test('a state file that cannot be removed ends nothing, and goes once it can be', async () => {
    const { client, paths, pid } = await bench.daemon('1.0.0')
    const sh = new Seen(await client.spawn(shell('sh', echoing)))
    const locks = entryWith(bench.folder('code'), 'locks', `if (process.env.CLIMANAGER_PTY_DAEMON_HANDOFF) require('fs').chmodSync(${JSON.stringify(paths.dir)}, 0o500)`)
    const raw = await bench.raw(paths)
    expect(await raw.ask({ t: 'handoff-check', ...target('2.0.0', locks) })).toMatchObject({ ok: true })
    void raw.ask({ t: 'handoff' })
    await until(() => bench.log(paths).includes('took over as') || sh.exit !== null)
    expect(sh.exit).toBeNull()
    sh.pty.write('on\r')
    await sh.shows(`heard on by ${sh.pty.pid}`)
    fs.chmodSync(paths.dir, 0o700)
    await until(() => states(paths).length === 0)
    const identity = (): any => JSON.parse(fs.readFileSync(path.join(paths.dir, 'daemon.identity'), 'utf8'))
    await until(() => identity().appVersion === '2.0.0')
    expect(identity().pid).toBe(pid)
})

test('a state that cannot be read is not left behind', async () => {
    const { client, paths, pid } = await bench.daemon('1.0.0')
    await client.spawn(shell('sh', echoing))
    const breaks = entryWith(bench.folder('code'), 'breaks', `const f = process.env.CLIMANAGER_PTY_DAEMON_HANDOFF; if (f) require('fs').truncateSync(f, 40)`)
    const raw = await bench.raw(paths)
    expect(await raw.ask({ t: 'handoff-check', ...target('2.0.0', breaks) })).toMatchObject({ ok: true })
    void raw.ask({ t: 'handoff' })
    await until(() => !alive(pid))
    expect(bench.log(paths)).toContain('could not take over: SyntaxError')
    expect(states(paths)).toEqual([])
})

test('a daemon that starts removes the states of daemons that are gone, not one a running daemon may be about to read', async () => {
    const userData = bench.folder('ud')
    const dir = path.join(userData, 'pty-daemon')
    fs.mkdirSync(dir, { mode: 0o700 })
    const gone = spawnSync('/usr/bin/true').pid
    expect(alive(gone)).toBe(false)
    for (const name of [`handoff-${process.pid}.json`, `handoff-${gone}.json`, `handoff-${gone}-rehearsal.json`]) fs.writeFileSync(path.join(dir, name), '{}', { mode: 0o600 })
    const { paths } = await bench.daemon('1.0.0', {}, daemonEntry, userData)
    expect(states(paths)).toEqual([`handoff-${process.pid}.json`])
})

test('a build that changes while the terminals are written out is not started', async () => {
    const { client, paths, pid } = await bench.daemon('1.0.0')
    const full = await fill(client)
    const entry = entryWith(bench.folder('code'), 'updated', '')
    const raw = await bench.raw(paths)
    expect(await raw.ask({ t: 'handoff-check', ...target('2.0.0', entry) })).toMatchObject({ ok: true })
    const answer = await whileWritingState(raw, paths, pid, () => fs.appendFileSync(entry, '// another update\n'))
    expect(answer).toMatchObject({ ok: false, error: 'the new build changed after its check' })
    full[0].pty.write('on\r')
    await full[0].shows(`heard on by ${full[0].pty.pid}`)
    expect(full.map((s) => s.snapshots)).toEqual(full.map(() => 0))
    expect(states(paths)).toEqual([])
})

test('a state file that cannot be removed after a refusal still gets its answer, and the next handoff works', async () => {
    const { client, paths, pid } = await bench.daemon('1.0.0')
    const full = await fill(client)
    const folder = bench.folder('code')
    const raw = await bench.raw(paths)

    const lock = `if (process.env.CLIMANAGER_PTY_DAEMON_REHEARSE) { require('fs').chmodSync(${JSON.stringify(paths.dir)}, 0o500); process.exit(1) }`
    const refused = await raw.ask({ t: 'handoff-check', ...target('2.0.0', entryWith(folder, 'locks', lock)) }, 10_000)
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining('rehearsal (exit 1)') })
    fs.chmodSync(paths.dir, 0o700)

    const wrapper = path.join(folder, 'app')
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec '${electronBinary}' "$@"\n`, { mode: 0o755 })
    expect(await raw.ask({ t: 'handoff-check', ...target('2.0.0'), execPath: wrapper })).toMatchObject({ ok: true })
    fs.chmodSync(wrapper, 0o644)
    const failed = await whileWritingState(raw, paths, pid, () => fs.chmodSync(paths.dir, 0o500))
    expect(failed).toMatchObject({ ok: false, error: expect.stringContaining('errno 13') })
    fs.chmodSync(paths.dir, 0o700)
    await until(() => states(paths).length === 0)

    const app = await bench.update(paths, '3.0.0')
    expect(app.handoffProblem).toBeNull()
    full[0].pty.write('on\r')
    await full[0].shows(`heard on by ${full[0].pty.pid}`)
})

test('the states of a check and of a handoff that both could not be removed both go once they can be', async () => {
    const { client, paths, pid } = await bench.daemon('1.0.0')
    await fill(client)
    const folder = bench.folder('code')
    const [a, b] = [await bench.raw(paths), await bench.raw(paths)]
    const wrapper = path.join(folder, 'app')
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec '${electronBinary}' "$@"\n`, { mode: 0o755 })
    expect(await a.ask({ t: 'handoff-check', ...target('2.0.0'), execPath: wrapper })).toMatchObject({ ok: true })
    fs.chmodSync(wrapper, 0o644)
    const lock = `if (process.env.CLIMANAGER_PTY_DAEMON_REHEARSE) { require('fs').chmodSync(${JSON.stringify(paths.dir)}, 0o500); process.exit(1) }`
    expect(await b.ask({ t: 'handoff-check', ...target('3.0.0', entryWith(folder, 'locks', lock)) })).toMatchObject({ ok: false })
    fs.chmodSync(paths.dir, 0o700)
    expect(await whileWritingState(a, paths, pid, () => fs.chmodSync(paths.dir, 0o500))).toMatchObject({ ok: false, error: expect.stringContaining('errno 13') })
    expect(states(paths).sort()).toEqual([`handoff-${pid}-rehearsal.json`, `handoff-${pid}.json`])
    fs.chmodSync(paths.dir, 0o700)
    await until(() => states(paths).length === 0, 5_000, 'one of them stays')
})

test('a checkout never asks: it shares the user data of the app a person works in', async () => {
    expect(handsOverFrom({ packaged: false, ownUserData: false })).toBe(false)
    expect(handsOverFrom({ packaged: true, ownUserData: false })).toBe(true)
    expect(handsOverFrom({ packaged: false, ownUserData: true })).toBe(true)
    const main = fs.readFileSync(path.join(REPO_ROOT, 'src/main/index.ts'), 'utf8')
    expect(main).toContain('handsOver: handsOverFrom({ packaged: app.isPackaged, ownUserData: Boolean(process.env.CLIMANGER_TEST_USERDATA) })')

    const { client, paths } = await bench.daemon('1.0.0')
    const sh = new Seen(await client.spawn(shell('sh', echoing)))
    const checkout = new PtyDaemonClient(paths, { ...target('2.0.0'), handsOver: false })
    expect(await checkout.list()).toHaveLength(1)
    await sleep(1_500)
    expect(checkout.daemonVersion).toBe('1.0.0')
    checkout.disconnect()
    expect(sh.snapshots).toBe(0)
    expect(bench.log(paths)).not.toContain('rehearsal')
})

test('two apps ask at once: each handoff starts the build that app had checked', async () => {
    const { paths } = await bench.daemon('1.0.0')
    const [a, b] = [await bench.raw(paths), await bench.raw(paths)]
    expect(await a.ask({ t: 'handoff-check', ...target('2.0.0') })).toMatchObject({ ok: true })
    expect(await b.ask({ t: 'handoff-check', ...target('3.0.0') })).toMatchObject({ ok: true })
    void a.ask({ t: 'handoff' })
    await until(() => bench.log(paths).includes('took over as'))
    expect(/took over as (\S+):/.exec(bench.log(paths))![1]).toBe('2.0.0')
})

test('keys kept for a slow start go in whole when the last is fresh, and not at all when it is not', async () => {
    const { client, paths } = await bench.daemon('1.0.0')
    for (const id of ['typing', 'left']) await client.spawn(shell(id, echoing))
    client.disconnect()
    const app = bench.client(paths, '2.0.0', entryWith(bench.folder('code'), 'slow', slowStart(5_800)))
    const [typing, left] = await Promise.all(['typing', 'left'].map(async (id) => new Seen((await app.attach(id))!.pty)))
    for (const s of [typing, left]) s.pty.confirmAttached()
    const tooLate: string[][] = []
    app.onInputTooLate = (ids) => tooLate.push(ids)
    await until(() => app.keepsInput, 45_000)
    typing.pty.write('echo ')
    left.pty.write('old\r')
    await sleep(5_400)
    expect(app.keepsInput).toBe(true)
    typing.pty.write('late\r')
    await until(() => typing.snapshots === 1 && left.snapshots === 1, 20_000)
    await typing.shows(`heard echo late by ${typing.pty.pid}`)
    expect(tooLate, 'whoever typed it is told').toEqual([['left']])
    left.pty.write('new\r')
    await left.shows(`heard new by ${left.pty.pid}`)
    expect(left.text).not.toContain('old')
})

test('kept keys are judged at one moment: time that passes while they go in does not cut them', async () => {
    const client = new PtyDaemonClient(ptyDaemonPaths(bench.folder('ud')), target('1.0.0'))
    const inside = client as unknown as { kept: unknown; send(m: { data: string }): boolean; releaseKept(to: 'it'): void }
    const sent: string[] = []
    const real = Date.now
    const typed = real()
    inside.kept = ['a', 'b', 'c'].map((data) => ({ at: typed, message: { t: 'input', id: 'sh', data } }))
    inside.send = (m) => {
        sent.push(m.data)
        return true
    }
    let clock = typed
    Date.now = () => (clock += 3_000)
    try {
        inside.releaseKept('it')
    } finally {
        Date.now = real
    }
    expect(sent).toEqual(['a', 'b', 'c'])
})

test('what a program printed last before it ended is in its last screen on the other side', async () => {
    const { client, paths } = await bench.daemon('1.0.0')
    const raw = await bench.raw(paths)
    for (const version of ['2.0.0', '3.0.0', '4.0.0']) {
        const asking = version === '2.0.0' ? raw : await bench.raw(paths)
        expect(await asking.ask({ t: 'handoff-check', ...target(version) })).toMatchObject({ ok: true })
        const id = `ends-${version}`
        await client.spawn(shell(id, `sleep 0.3; jot -b "$(jot -b 한글 -s '' 90)" 6000; echo LAST-WORDS`, { cols: 200, rows: 40 }))
        client.disconnect()
        // Not through ask(): it looks every 5 ms, and the parser may be done by then.
        const ended = new Promise<void>((resolve) => {
            const list = (): void => asking.send({ t: 'list', rid: 9_000 })
            asking.socket.on('data', () => {
                const last = asking.lines.at(-1)
                if (last?.rid !== 9_000) return
                if (last.terminals.some((t: any) => t.id === id && t.exited)) {
                    asking.lines.push({ t: 'seen' })
                    asking.send({ t: 'handoff', rid: 9_001 })
                    resolve()
                } else list()
            })
            list()
        })
        await ended
        await until(() => bench.log(paths).includes(`took over as ${version}`))
        const after = await bench.raw(paths)
        const reply = await after.ask({ t: 'attach', id })
        expect(reply.attach.snapshot.slice(-400), version).toContain('LAST-WORDS')
        after.socket.destroy()
    }
})

test('«Terminate All» reaches new code that takes longer to say hello than one attempt waits', async () => {
    const { client, paths, pid } = await bench.daemon('1.0.0')
    const sh = await client.spawn(shell('sh', echoing))
    client.disconnect()
    const app = bench.client(paths, '2.0.0', entryWith(bench.folder('code'), 'slow', slowStart(2_600)))
    await app.list()
    await until(() => app.keepsInput, 45_000)
    const from = Date.now()
    await app.shutdown()
    // As the app quits: whatever was not sent by now never is.
    app.disconnect()
    expect(Date.now() - from).toBeLessThan(5_500)
    await until(() => !alive(sh.pid) && !alive(pid), 3_000, 'the shell outlived «Terminate All»')
})

test('a sequence opened by a C1 control is carried from its start, without the text before it', async () => {
    const terminal = new Terminal({ allowProposedApi: true })
    const open = new OpenEscape()
    for (const [data, carried] of [['abc\x9b31', '\x9b31'], ['m', ''], ['x\x9dti', '\x9dti'], ['tle', '\x9dtitle'], ['\x07y', ''], ['z\x1b[3', '\x1b[3'], ['1mw', '']]) {
        await new Promise<void>((resolve) => terminal.write(data, resolve))
        open.parsed(terminal, data)
        expect(open.text, JSON.stringify(data)).toBe(carried)
    }
    terminal.dispose()
})
