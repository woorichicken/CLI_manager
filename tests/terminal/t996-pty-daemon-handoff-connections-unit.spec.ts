import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { readClient } from '../../src/main/ptyDaemon/handoff'
import { commandTransport } from '../../src/main/ptyDaemon/remoteTransport'
import { APP_ROOT } from './helpers'
import { Bench, Seen, alive, daemonEntry, descriptors, electronBinary, entryWith, shell, sleep, until, unixSockets, type Raw } from './fixtures/daemon-handoff'

/** T996, third part — a connection of an app that did not ask for the handoff goes on through it (decision 0023). */

let bench: Bench
test.beforeEach(() => {
    bench = new Bench()
})
test.afterEach(() => bench.end())

type Paths = ReturnType<typeof ptyDaemonPaths>
const target = (appVersion: string, entry = daemonEntry): { execPath: string; entry: string; appVersion: string } => ({ execPath: electronBinary, entry, appVersion })
const sized = 'while read x; do case $x in size) stty size;; end) exit 11;; *) echo "heard $x by $$";; esac; done'
const shown = (raw: Raw, id: string): string => raw.lines.filter((l) => l.t === 'output' && l.id === id).map((l) => l.data).join('')
const greetings = (raw: Raw): number => raw.lines.filter((l) => l.t === 'hello').length

async function handOver(asking: Raw, version: string, entry = daemonEntry): Promise<void> {
    expect(await asking.ask({ t: 'handoff-check', ...target(version, entry) })).toMatchObject({ ok: true })
    expect(await asking.ask({ t: 'handoff' }, 10_000)).toEqual({ gone: true })
}

async function attached(raw: Raw, id: string): Promise<any> {
    const { attach } = await raw.ask({ t: 'attach', id })
    raw.send({ t: 'attached', id, gen: attach.gen })
    return attach
}

/** An app on another Mac, through the real bridge. */
function otherMac(paths: Paths): PtyDaemonClient {
    const command = 'ELECTRON_RUN_AS_NODE=1 exec "$0" "$1" --user-data "$2"'
    const transport = commandTransport('sh', ['-c', command, electronBinary, path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js'), path.dirname(paths.dir)], 'fake-host', {
        ...process.env,
        HOME: bench.folder('home'),
        SHELL: '/bin/sh'
    })
    return new PtyDaemonClient(ptyDaemonPaths(bench.folder('unused')), { execPath: '/nonexistent', entry: '/nonexistent', appVersion: '9.0.0' }, { transport })
}

test('another Mac on the bridge keeps its session, its connection and its size; it cannot ask for a handoff itself', async () => {
    const { client, paths } = await bench.daemon()
    const mac = otherMac(paths)
    try {
        const far = new Seen(await mac.spawn({ ...shell('far', sized, { cols: 91, rows: 27 }), meta: { from: 'MacBook' } }))
        const here = new Seen((await client.attach('far'))!.pty)
        here.pty.confirmAttached()
        // This Mac asks for its own size: it waits while the other Mac watches, across the handoff too.
        here.pty.resize(120, 40)
        await sleep(100)
        expect(mac.daemonVersion).toBe('1.0.0')
        const { generation } = client.daemon!
        const dropped: boolean[] = []
        mac.onConnection = (up) => dropped.push(up)
        expect((await bench.update(paths, '2.0.0')).handoffProblem).toBeNull()
        await until(() => mac.daemonVersion === '2.0.0' && client.daemonVersion === '2.0.0', 5_000, 'the new version is not known on a connection that went on')
        expect(mac.daemon?.generation).toBe(generation)
        far.pty.write('size\r')
        await far.shows('27 91')
        far.pty.write('from-afar\r')
        await far.shows(`heard from-afar by ${far.pty.pid}`)
        await here.shows(`heard from-afar by ${far.pty.pid}`)
        const ask = (mac as unknown as { request(m: object): Promise<unknown> }).request.bind(mac)
        expect(await ask({ t: 'handoff-check', rid: 0, ...target('3.0.0') })).toMatchObject({ ok: false, error: 'not_allowed' })
        expect(await ask({ t: 'handoff', rid: 0 })).toMatchObject({ ok: false, error: 'not_allowed' })
        expect([far.snapshots, here.snapshots, dropped]).toEqual([0, 0, []])
        far.pty.write('end\r')
        await until(() => far.exit !== null && here.exit !== null)
        expect([far.exit, here.exit]).toEqual([{ exitCode: 11 }, { exitCode: 11 }])
    } finally {
        mac.disconnect()
    }
})

test('what is typed all the while, here and on another Mac, arrives once and in order', async () => {
    const { client, paths } = await bench.daemon()
    const mac = otherMac(paths)
    try {
        const file = path.join(bench.folder('got'), 'got')
        const taking = (name: string): string => `stty raw -echo; echo ready; exec cat > '${file}-${name}'`
        const typed = {
            far: new Seen(await mac.spawn({ ...shell('far', taking('far')), meta: { from: 'MacBook' } })),
            mine: new Seen(await client.spawn(shell('mine', taking('mine'))))
        }
        // Full histories: writing them out is what takes the time.
        const full = await Promise.all(Array.from({ length: 12 }, async (_, i) => new Seen(await client.spawn(shell(`full-${i}`, `jot -b "$(jot -b x -s '' 180)" 2100; echo filled; exec cat`, { cols: 200, rows: 40 })))))
        await Promise.all([...full.map((s) => s.shows('filled', 20_000)), ...Object.values(typed).map((s) => s.shows('ready'))])
        let n = 0
        let typing = true
        let refused = 0
        const typist = (async () => {
            while (typing) {
                n++
                for (const s of Object.values(typed)) {
                    if (s.pty.writable) s.pty.write(`<${n}>`)
                    else refused++
                }
                await sleep(1)
            }
        })()
        expect((await bench.update(paths, '2.0.0')).handoffProblem).toBeNull()
        await sleep(500)
        typing = false
        await typist
        expect(refused).toBe(0)
        const wanted = Array.from({ length: n }, (_, i) => `<${i + 1}>`).join('')
        for (const name of Object.keys(typed)) await until(() => fs.readFileSync(`${file}-${name}`, 'utf8') === wanted, 5_000, `not all of ${n} for ${name}, or not in order`)
    } finally {
        mac.disconnect()
    }
})

test('a message cut in half, in the middle of a character, is read as one', async () => {
    const { client, paths } = await bench.daemon()
    const sh = new Seen(await client.spawn(shell('sh', sized)))
    const [asking, typing] = [await bench.raw(paths), await bench.raw(paths)]
    for (const [at, version] of ['2.0.0', '3.0.0'].entries()) {
        const line = Buffer.from(JSON.stringify({ t: 'input', id: 'sh', data: `가운데${at}\r` }) + '\n')
        const cut = line.indexOf(Buffer.from('운')) + 1 + at
        typing.socket.write(line.subarray(0, cut))
        await sleep(100)
        await handOver(at === 0 ? asking : await bench.raw(paths), version)
        await until(() => greetings(typing) === at + 2)
        typing.socket.write(line.subarray(cut))
        await sh.shows(`heard 가운데${at} by ${sh.pty.pid}`)
    }
})

test('input the program had not taken goes in before what the connection brings', async () => {
    const { client, paths } = await bench.daemon()
    const folder = bench.folder('input')
    const [go, got] = [path.join(folder, 'go'), path.join(folder, 'got')]
    const reader = new Seen(await client.spawn(shell('reader', `stty raw -echo; echo ready; while [ ! -e '${go}' ]; do sleep 0.05; done; exec cat > '${got}'`)))
    await reader.shows('ready')
    const [asking, typing] = [await bench.raw(paths), await bench.raw(paths)]
    // Far past what the kernel queues for a terminal nobody reads: the rest waits in the daemon.
    const before = Array.from({ length: 6_000 }, (_, i) => `<${i}>`).join('')
    typing.send({ t: 'input', id: 'reader', data: before })
    expect(await asking.ask({ t: 'handoff-check', ...target('2.0.0') })).toMatchObject({ ok: true })
    const gone = asking.ask({ t: 'handoff' })
    while (!bench.log(paths).includes('so far')) await new Promise((resolve) => setImmediate(resolve))
    for (const word of ['one ', 'two ', 'three']) typing.send({ t: 'input', id: 'reader', data: word })
    expect(await gone).toEqual({ gone: true })
    await until(() => greetings(typing) === 2)
    fs.writeFileSync(go, '')
    const wanted = `${before}one two three`
    await until(() => fs.existsSync(got) && fs.statSync(got).size === wanted.length, 15_000)
    expect(fs.readFileSync(got, 'utf8') === wanted).toBe(true)
})

test('a connection from another Mac may do no more than before', async () => {
    const { client, paths } = await bench.daemon()
    const own = new Seen(await client.spawn(shell('own', sized)))
    const [asking, far] = [await bench.raw(paths), await bench.raw(paths, 'remote')]
    const refusals = async (): Promise<unknown[]> => {
        far.send({ t: 'kill', id: 'own' })
        far.send({ t: 'resize', id: 'own', cols: 50, rows: 10 })
        const answers = [await far.ask({ t: 'shutdown' }), await far.ask({ t: 'handoff-check', ...target('3.0.0') }), await far.ask({ t: 'handoff' }), await far.ask({ t: 'spawn', ...shell('own', 'exit 1') })]
        return answers.map((a) => a.error)
    }
    const all = ['not_allowed', 'not_allowed', 'not_allowed', 'not_allowed']
    expect(await refusals()).toEqual(all)
    await handOver(asking, '2.0.0')
    await until(() => greetings(far) === 2)
    expect(await refusals()).toEqual(all)
    expect(await far.ask({ t: 'spawn', ...shell('theirs', sized) })).toMatchObject({ ok: true })
    expect((await client.list())!.find((r) => r.id === 'theirs')?.meta?.from).toBe('another Mac')
    own.pty.write('size\r')
    await own.shows('24 80')
    expect(own.exit).toBeNull()
})

test('a connection the new code cannot read whole is closed, never taken for one of this Mac', async () => {
    const whole = { fd: 9, remote: true, partialLine: '', partialCharacter: '', ptys: [0] }
    expect(readClient(whole, 1)).toEqual(whole)
    for (const wrong of [{ remote: undefined }, { remote: 'yes' }, { fd: -1 }, { fd: '9' }, { partialLine: null }, { partialCharacter: undefined }, { ptys: [1] }, { ptys: null }]) expect(readClient({ ...whole, ...wrong }, 1)).toBeNull()

    const { client, paths, pid } = await bench.daemon()
    const sh = new Seen(await client.spawn(shell('sh', sized)))
    const [asking, far, other] = [await bench.raw(paths), await bench.raw(paths, 'remote'), await bench.raw(paths)]
    const before = unixSockets(pid)
    const forgets = `const f = process.env.CLIMANAGER_PTY_DAEMON_HANDOFF
if (f) { const fs = require('fs'); const s = JSON.parse(fs.readFileSync(f, 'utf8')); for (const c of s.clients) if (c.remote) delete c.remote; fs.writeFileSync(f, JSON.stringify(s)) }`
    await handOver(asking, '2.0.0', entryWith(bench.folder('code'), 'forgets', forgets))
    await until(() => far.socket.destroyed && greetings(other) === 2)
    expect(await other.ask({ t: 'list' })).toMatchObject({ ok: true })
    sh.pty.write('on\r')
    await sh.shows(`heard on by ${sh.pty.pid}`)
    await until(() => unixSockets(pid) === before - 2, 5_000, 'its descriptor stays open')
})

test('new code on whose side a connection is no longer attached does not pass the rehearsal', async () => {
    const { client, paths } = await bench.daemon()
    const sh = new Seen(await client.spawn(shell('sh', sized)))
    const detaches = `const f = process.env.CLIMANAGER_PTY_DAEMON_REHEARSE
if (f) { const fs = require('fs'); const s = JSON.parse(fs.readFileSync(f, 'utf8')); for (const c of s.clients) c.ptys = []; fs.writeFileSync(f, JSON.stringify(s)) }`
    const app = await bench.update(paths, '2.0.0', entryWith(bench.folder('code'), 'detaches', detaches))
    expect(app.handoffProblem).toMatch(/failed its rehearsal/)
    expect(bench.log(paths)).toContain('the connection did not come across')
    sh.pty.write('on\r')
    await sh.shows(`heard on by ${sh.pty.pid}`)
})

test('a program that ends right after: the connection that went on hears it, and so does the app that comes back later', async () => {
    const { client, paths } = await bench.daemon()
    await client.spawn(shell('sh', sized))
    client.disconnect()
    const [asking, staying] = [await bench.raw(paths), await bench.raw(paths)]
    for (const raw of [asking, staying]) await attached(raw, 'sh')
    await handOver(asking, '2.0.0')
    staying.send({ t: 'input', id: 'sh', data: 'end\r' })
    await until(() => staying.lines.some((l) => l.t === 'exit'))
    await sleep(300)
    const back = await bench.raw(paths)
    expect((await attached(back, 'sh')).exited).toMatchObject({ exitCode: 11 })
    await until(() => back.lines.some((l) => l.t === 'exit' && l.exitCode === 11))
})

test('a connection with something still on its way to it does not go on: its app comes back, and its size stands meanwhile', async () => {
    const { client, paths } = await bench.daemon()
    const far = await bench.raw(paths, 'remote')
    await far.ask({ t: 'spawn', ...shell('far', `read go; jot -b "$(jot -b x -s '' 80)" 40000; ${sized}`, { cols: 91, rows: 27 }) })
    const here = new Seen((await client.attach('far'))!.pty)
    here.pty.confirmAttached()
    here.pty.resize(120, 40)
    far.socket.pause()
    here.pty.write('go\r')
    await sleep(600)
    const asking = await bench.raw(paths)
    await handOver(asking, '2.0.0')
    far.socket.resume()
    await until(() => far.socket.destroyed)
    const back = await bench.raw(paths, 'remote')
    expect(await attached(back, 'far')).toMatchObject({ cols: 91, rows: 27 })
    back.send({ t: 'input', id: 'far', data: 'size\r' })
    await until(() => shown(back, 'far').includes('27 91'), 15_000)
    back.socket.destroy()
    await until(() => here.text.length > 0)
    here.pty.write('size\r')
    await here.shows('40 120', 15_000)
})

for (const crossed of [1, 2]) {
    test(`a connection that went on ${crossed === 1 ? 'once' : 'twice'} is closed like any other when it does not go on the next time`, async () => {
        const { client, paths, pid } = await bench.daemon()
        await client.spawn(shell('far', `read go; jot -b "$(jot -b x -s '' 80)" 40000; ${sized}`))
        const sh = new Seen(await client.spawn(shell('sh', sized)))
        const [attaching, receiving, asking, staying] = [await bench.raw(paths, 'remote'), await bench.raw(paths, 'remote'), await bench.raw(paths), await bench.raw(paths, 'remote')]
        await attached(receiving, 'far')
        for (const raw of [attaching, asking, staying]) await attached(raw, 'sh')
        for (let i = 0; i < crossed; i++) {
            await handOver(await bench.raw(paths), `${i + 2}.0.0`)
            await until(() => [attaching, receiving, asking, staying].every((raw) => greetings(raw) === i + 2))
        }
        expect(await attaching.ask({ t: 'attach', id: 'sh' })).toMatchObject({ ok: true })
        receiving.socket.pause()
        staying.send({ t: 'input', id: 'far', data: 'go\r' })
        await sleep(600)

        // The one that asks learns from its connection's end that it happened.
        await handOver(asking, '8.0.0')
        receiving.socket.resume()
        await until(() => attaching.socket.destroyed && receiving.socket.destroyed, 5_000, 'one is still open, and nobody reads it')
        await until(() => greetings(staying) === crossed + 2)
        const back = await bench.raw(paths, 'remote')
        await attached(back, 'sh')
        back.send({ t: 'input', id: 'sh', data: 'back\r' })
        await until(() => shown(back, 'sh').includes(`heard back by ${sh.pty.pid}`))
        // Its listener, this app's, the one that stayed and the one that came back.
        await until(() => unixSockets(pid) === 4, 5_000, 'a socket is left over')
    })
}

test('a handoff that does not happen closes no connection, one that went on before included', async () => {
    const { client, paths } = await bench.daemon()
    const sh = new Seen(await client.spawn(shell('sh', sized)))
    const [far, asking] = [await bench.raw(paths, 'remote'), await bench.raw(paths)]
    await attached(far, 'sh')
    await handOver(await bench.raw(paths), '2.0.0')
    await until(() => greetings(far) === 2)
    const wrapper = path.join(bench.folder('exe'), 'app')
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec '${electronBinary}' "$@"\n`, { mode: 0o755 })
    expect(await asking.ask({ t: 'handoff-check', ...target('3.0.0'), execPath: wrapper })).toMatchObject({ ok: true })
    fs.chmodSync(wrapper, 0o644)
    far.send({ t: 'attach', id: 'sh', rid: 900 })
    expect(await asking.ask({ t: 'handoff' }, 10_000)).toMatchObject({ ok: false, error: expect.stringContaining('errno 13') })
    await until(() => far.lines.some((l) => l.rid === 900))
    far.send({ t: 'attached', id: 'sh' })
    far.send({ t: 'input', id: 'sh', data: 'still\r' })
    await until(() => shown(far, 'sh').includes(`heard still by ${sh.pty.pid}`))
    expect([greetings(far), greetings(asking), asking.socket.destroyed]).toEqual([2, 2, false])
    await attached(far, 'sh')
    expect(await far.ask({ t: 'attach', id: 'sh' })).toMatchObject({ ok: true })
    await handOver(asking, '4.0.0')
    await until(() => far.socket.destroyed, 5_000, 'the refused handoff left it open for the next one')
})

test('what the daemon starts after a handoff holds none of its connections or terminals', async () => {
    const { client, paths } = await bench.daemon()
    const sh = new Seen(await client.spawn(shell('sh', sized)))
    const other = await bench.raw(paths)
    await handOver(await bench.raw(paths), '2.0.0')
    await until(() => greetings(other) === 2)
    const folder = bench.folder('held')
    const lists = `if (process.env.CLIMANAGER_PTY_DAEMON_REHEARSE) { const f = '${folder}/' + process.pid; const fs = require('fs'); if (!fs.existsSync(f)) fs.writeFileSync(f, require('child_process').execFileSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(process.pid), '-d', '0-65535']).toString()) }`
    const fresh = new Seen(await client.spawn(shell('fresh', sized)))
    const held = (rows: string): string[] => rows.split('\n').filter((row) => row.includes(path.basename(paths.socket)) || row.includes('/dev/ptmx'))
    expect(unixSockets(fresh.pty.pid)).toBe(0)
    expect(descriptors(fresh.pty.pid).ptmx).toBe(0)
    await handOver(await bench.raw(paths), '3.0.0', entryWith(bench.folder('code'), 'lists', lists))
    const [rehearsal] = fs.readdirSync(folder)
    expect(held(fs.readFileSync(path.join(folder, rehearsal), 'utf8'))).toEqual([])
    sh.pty.write('on\r')
    await sh.shows(`heard on by ${sh.pty.pid}`)
})

test('ten connections through three handoffs: all go on, and none is left over', async () => {
    const { client, paths, pid } = await bench.daemon()
    const sh = new Seen(await client.spawn(shell('sh', sized)))
    const ten = await Promise.all(Array.from({ length: 10 }, (_, i) => bench.raw(paths, i % 2 ? 'remote' : undefined)))
    for (const raw of ten) await attached(raw, 'sh')
    const before = unixSockets(pid)
    for (const version of ['2.0.0', '3.0.0', '4.0.0']) {
        const asking = await bench.raw(paths)
        await handOver(asking, version)
        await until(() => ten.every((raw) => raw.lines.some((l) => l.t === 'hello' && l.appVersion === version)))
        for (const [i, raw] of ten.entries()) raw.send({ t: 'input', id: 'sh', data: `${version}-${i}\r` })
        await until(() => ten.every((raw) => ten.every((_, i) => shown(raw, 'sh').includes(`heard ${version}-${i} by ${sh.pty.pid}`))))
        await until(() => unixSockets(pid) === before, 5_000, 'one is left over')
    }
    for (const raw of ten) raw.socket.destroy()
    await until(() => unixSockets(pid) === before - ten.length)
    expect([alive(sh.pty.pid), sh.snapshots]).toEqual([true, 0])
})
