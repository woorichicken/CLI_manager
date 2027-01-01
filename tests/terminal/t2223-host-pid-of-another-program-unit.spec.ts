import { expect, test } from '@playwright/test'
import childProcess, { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { PTY_DAEMON_PROTOCOL } from '../../src/main/ptyDaemon/protocol'

const HOUR = 3_600_000
const realExecFileSync = childProcess.execFileSync
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

let root: string
test.beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 't2223-')) })
test.afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

test.describe('T2223 the terminal host that left its pid', () => {
    test.setTimeout(60_000)
    const children: ChildProcess[] = []
    const shells: number[] = []
    test.afterEach(() => {
        childProcess.execFileSync = realExecFileSync
        for (const child of children.splice(0)) child.kill('SIGKILL')
        for (const shell of shells.splice(0)) {
            // its own: the folder of this test is in its arguments, which another program that got the pid since does not have
            try { if (realExecFileSync('/bin/ps', ['-o', 'args=', '-p', String(shell)], { encoding: 'utf8' }).includes(root)) process.kill(-shell, 'SIGKILL') } catch { /* ended with its host */ }
        }
    })

    /** `ps` that does not answer once `silent()` says so. */
    const psSilentWhen = (silent: () => boolean): void => {
        childProcess.execFileSync = ((file: string, ...rest: [string[], object]) => {
            if (file === '/bin/ps' && silent()) throw Object.assign(new Error('spawnSync /bin/ps ETIMEDOUT'), { code: 'ETIMEDOUT' })
            return realExecFileSync(file, ...rest)
        }) as typeof realExecFileSync
    }

    const entry = (): string => path.join(root, 'host.cjs')
    const heard = (): string => { try { return fs.readFileSync(path.join(root, 'heard'), 'utf8') } catch { return '' } }

    /** A host that runs without its socket: it notes each signal, and SIGTERM ends it unless `deaf`. */
    async function host(deaf = false): Promise<ChildProcess> {
        fs.writeFileSync(entry(), `const fs = require('fs')
for (const name of ['SIGUSR1', 'SIGTERM']) process.on(name, () => {
    fs.appendFileSync(${JSON.stringify(path.join(root, 'heard'))}, name + ' ')
    if (name === 'SIGTERM' && !${deaf}) process.exit(0)
})
const shell = require('child_process').spawn('/bin/sh', ['-c', "trap '' HUP; while :; do sleep 1; done", ${JSON.stringify(root)}], { detached: true, stdio: 'ignore' })
fs.writeFileSync(${JSON.stringify(path.join(root, 'shell'))}, String(shell.pid))
fs.writeFileSync(${JSON.stringify(path.join(root, 'up'))}, '')
setInterval(() => {}, 1000)`)
        const child = spawn(process.execPath, [entry()], { stdio: 'ignore' })
        children.push(child)
        await expect.poll(() => fs.existsSync(path.join(root, 'up'))).toBe(true)
        shells.push(Number(fs.readFileSync(path.join(root, 'shell'), 'utf8')))
        return child
    }

    function another(): ChildProcess {
        const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore' })
        children.push(child)
        return child
    }

    function clientOf(pid: number, startedAtMs = Date.now()): PtyDaemonClient {
        const paths = ptyDaemonPaths(path.join(root, 'data'))
        fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
        fs.writeFileSync(path.join(paths.dir, 'daemon.pid'), `${pid}\nleft\n`)
        fs.writeFileSync(path.join(paths.dir, 'daemon.identity'), JSON.stringify({ pid, protocol: PTY_DAEMON_PROTOCOL, startedAtMs, relisten: 'SIGUSR1' }))
        // a host this app may not start here: only what it does to the one that runs is looked at
        return new PtyDaemonClient(paths, { execPath: '/usr/bin/false', entry: entry() })
    }

    for (const [when, startedAt] of [['before the Mac started', () => Date.now() - os.uptime() * 1000 - HOUR], ['a moment ago', () => Date.now()]] as const) {
        test(`another program with that pid gets no signal while \`ps\` does not answer, noted ${when}`, async () => {
            const other = another()
            const client = clientOf(other.pid!, startedAt())
            let silent = true
            psSilentWhen(() => silent)
            expect.soft(await client.listForTakeover(), 'it may be the host: asked again').toBe('silent')
            await sleep(300)
            expect.soft([other.signalCode, other.exitCode]).toEqual([null, null])
            silent = false
            expect(await client.listForTakeover(), 'another program, now that `ps` answers').toBeNull()
            await sleep(300)
            expect([other.signalCode, other.exitCode]).toEqual([null, null])
        })
    }

    test('nothing is ended when `ps` stops answering before the end', async () => {
        const child = await host()
        const client = clientOf(child.pid!)
        const from = Date.now() + 1_000
        psSilentWhen(() => Date.now() > from)
        expect.soft(await client.listForTakeover()).toBe('silent')
        expect(heard()).toBe('SIGUSR1 ')
        expect([child.signalCode, child.exitCode]).toEqual([null, null])
    })

    test('only the shells are killed when `ps` stops answering after the host was told to end', async () => {
        const child = await host(true)
        const shell = Number(fs.readFileSync(path.join(root, 'shell'), 'utf8'))
        const client = clientOf(child.pid!)
        psSilentWhen(() => heard().includes('SIGTERM'))
        expect.soft(await client.listForTakeover()).toBe('silent')
        expect.soft([child.signalCode, child.exitCode]).toEqual([null, null])
        await expect.poll(() => { try { return process.kill(shell, 0) } catch { return false } }).toBe(false)
    })

    for (const deaf of [false, true]) {
        test(`a host that never listens again is ended${deaf ? ', deaf to SIGTERM too' : ''}, once \`ps\` answers again`, async () => {
            const child = await host(deaf)
            const client = clientOf(child.pid!)
            let silent = true
            psSilentWhen(() => silent)
            expect.soft(await client.listForTakeover()).toBe('silent')
            silent = false
            expect(await client.listForTakeover()).toBeNull()
            expect.soft(client.replacedHostAt).not.toBeNull()
            expect(deaf ? child.signalCode : child.exitCode).toBe(deaf ? 'SIGKILL' : 0)
        })
    }

    test('no second host starts beside one that `ps` named only while it was waited for', async () => {
        const child = await host()
        const client = clientOf(child.pid!)
        const until = Date.now() + 1_000
        psSilentWhen(() => Date.now() < until)
        await expect(client.ensure()).rejects.toThrow(/did not end/)
        expect([child.signalCode, child.exitCode]).toEqual([null, null])
    })

    for (const by of [-60_000, HOUR]) {
        test(`a host that never listens again is ended when the clock moves by ${by / 1000}s meanwhile`, async () => {
            const child = await host()
            const client = clientOf(child.pid!)
            const now = Date.now
            const from = now() + 1_000
            Date.now = () => now() + (now() > from ? by : 0)
            try {
                expect(await client.listForTakeover()).toBeNull()
            } finally {
                Date.now = now
            }
            expect(child.exitCode).toBe(0)
        })
    }

    test('a host that noted its start late is there', async () => {
        const child = await host()
        const seen = [-10_000, 0, 30_000, 2 * HOUR].map((lateBy) => clientOf(child.pid!, Date.now() + lateBy).daemonAlive())
        expect(seen).toEqual([false, true, true, false])
    })

    test('a host that noted its start late is waited for, and gets no signal', async () => {
        const child = await host()
        expect(await clientOf(child.pid!, Date.now() + 30_000).listForTakeover()).toBeNull()
        expect(heard()).toBe('')
        expect([child.signalCode, child.exitCode]).toEqual([null, null])
    })

    test('another program with that pid that only names the host gets no signal, its start noted late', async () => {
        fs.writeFileSync(entry(), '')
        const other = spawn('/usr/bin/tail', ['-f', entry()], { stdio: 'ignore' })
        children.push(other)
        await clientOf(other.pid!, Date.now() + 30_000).listForTakeover()
        await sleep(300)
        expect([other.signalCode, other.exitCode]).toEqual([null, null])
    })
})
