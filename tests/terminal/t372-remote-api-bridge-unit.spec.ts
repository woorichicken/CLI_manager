import { test, expect } from '@playwright/test'
import { chmodSync, existsSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { REMOTE_API_RETRY_MS, RemoteApiBridge, remoteForwardSpec, type RemoteApiTarget } from '../../src/main/RemoteApiBridge'
import { shQuote } from '../../src/shared/remoteSession'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

const HOST = 'macmini'
const TOKEN = 'tok-' + 'x'.repeat(40)

interface Rig {
    box: Sandbox
    bridge: RemoteApiBridge
    target: { value: RemoteApiTarget | null }
    clock: { now: number }
    argv: () => string[]
    sshO: () => string[]
    discovery: string
    logs: string[]
}

function rig(): Rig {
    const box = sandbox()
    const argvLog = join(box.root, 'argv.txt')
    writeFileSync(argvLog, '')
    const wrapper = join(box.bin, 'ssh-wrap')
    writeFileSync(wrapper, ['#!/bin/sh', `printf '%s\\n' "$*" >> ${shQuote(argvLog)}`, `exec ${shQuote(join(box.bin, 'ssh'))} "$@"`, ''].join('\n'))
    chmodSync(wrapper, 0o755)
    const target = { value: { port: 47821, token: TOKEN } as RemoteApiTarget | null }
    const clock = { now: 1_000_000 }
    const logs: string[] = []
    const bridge = new RemoteApiBridge({
        apiTarget: () => target.value,
        instanceId: 'run-1',
        pid: 4242,
        controlDir: join(box.root, 'ctl'),
        sshBinary: wrapper,
        now: () => clock.now,
        log: (line) => logs.push(line)
    })
    return {
        box, bridge, target, clock, logs,
        argv: () => readFileSync(argvLog, 'utf8').split('\n').filter(Boolean),
        sshO: () => readFileSync(box.log, 'utf8').split('\n').filter((line) => line.startsWith('ssh-O ')),
        discovery: join(box.home, '.climanager', 'control-api.json')
    }
}

function done(r: Rig): void {
    rmSync(r.box.root, { recursive: true, force: true })
}

test.describe('T372 remote Control API bridge — unit', () => {
    test('API on: forward the port, then write the host discovery file (0600) with url, token, pid and our mark', async () => {
        const r = rig()
        try {
            await r.bridge.hostReachable(HOST)
            expect(r.sshO()).toEqual([`ssh-O forward ${remoteForwardSpec(47821)} ${HOST}`])
            expect(remoteForwardSpec(47821)).toBe('127.0.0.1:47821:127.0.0.1:47821')
            const written = JSON.parse(readFileSync(r.discovery, 'utf8'))
            expect(written).toEqual({ url: 'http://127.0.0.1:47821', mcpUrl: 'http://127.0.0.1:47821/mcp', token: TOKEN, pid: 4242, remoteFrom: 'run-1' })
            expect(statSync(r.discovery).mode & 0o777).toBe(0o600)
            expect(statSync(join(r.box.home, '.climanager')).mode & 0o777).toBe(0o700)
            expect(r.bridge.status(HOST)).toEqual({ state: 'ready', port: 47821 })
            expect(r.argv().some((line) => line.includes(TOKEN))).toBe(false)
        } finally {
            done(r)
        }
    })

    test('nothing changed: the next tick runs no ssh at all', async () => {
        const r = rig()
        try {
            await r.bridge.hostReachable(HOST)
            const calls = r.argv().length
            await r.bridge.hostReachable(HOST)
            await r.bridge.hostReachable(HOST)
            expect(r.argv().length).toBe(calls)
        } finally {
            done(r)
        }
    })

    test('API off and never forwarded: no ssh', async () => {
        const r = rig()
        try {
            r.target.value = null
            await r.bridge.hostReachable(HOST)
            expect(r.argv()).toEqual([])
        } finally {
            done(r)
        }
    })

    test('a new token rewrites the file only; a new port cancels the old forward first', async () => {
        const r = rig()
        try {
            await r.bridge.hostReachable(HOST)
            r.target.value = { port: 47821, token: 'tok-new' }
            await r.bridge.hostReachable(HOST)
            expect(r.sshO()).toEqual([`ssh-O forward ${remoteForwardSpec(47821)} ${HOST}`])
            expect(JSON.parse(readFileSync(r.discovery, 'utf8')).token).toBe('tok-new')
            r.target.value = { port: 50000, token: 'tok-new' }
            await r.bridge.hostReachable(HOST)
            expect(r.sshO()).toEqual([
                `ssh-O forward ${remoteForwardSpec(47821)} ${HOST}`,
                `ssh-O cancel ${remoteForwardSpec(47821)} ${HOST}`,
                `ssh-O forward ${remoteForwardSpec(50000)} ${HOST}`
            ])
            expect(JSON.parse(readFileSync(r.discovery, 'utf8')).url).toBe('http://127.0.0.1:50000')
        } finally {
            done(r)
        }
    })

    test('API switched off: the forward is cancelled and our file removed', async () => {
        const r = rig()
        try {
            await r.bridge.hostReachable(HOST)
            r.target.value = null
            await r.bridge.hostReachable(HOST)
            expect(r.sshO().at(-1)).toBe(`ssh-O cancel ${remoteForwardSpec(47821)} ${HOST}`)
            expect(existsSync(r.discovery)).toBe(false)
            expect(r.bridge.status(HOST)).toBeUndefined()
        } finally {
            done(r)
        }
    })

    test('a discovery file the host\'s own app wrote is left alone, and not retried every tick', async () => {
        const r = rig()
        try {
            mkdirSync(join(r.box.home, '.climanager'), { recursive: true })
            const own = JSON.stringify({ url: 'http://127.0.0.1:47821', token: 'host-own', pid: 1 })
            writeFileSync(r.discovery, own)
            await r.bridge.hostReachable(HOST)
            expect(readFileSync(r.discovery, 'utf8')).toBe(own)
            expect(r.bridge.status(HOST)?.state).toBe('foreign_discovery')
            const calls = r.argv().length
            await r.bridge.hostReachable(HOST)
            expect(r.argv().length).toBe(calls)
            r.target.value = null
            await r.bridge.hostReachable(HOST)
            expect(readFileSync(r.discovery, 'utf8')).toBe(own)
        } finally {
            done(r)
        }
    })

    test('a forward ssh refuses (port taken, or forwarding off): no file; tried again only after the retry time', async () => {
        const r = rig()
        try {
            writeFileSync(join(r.box.root, 'forward-fail'), '')
            await r.bridge.hostReachable(HOST)
            expect(existsSync(r.discovery)).toBe(false)
            expect(r.bridge.status(HOST)?.state).toBe('forward_failed')
            expect(r.logs.some((line) => line.includes('could not forward port 47821'))).toBe(true)
            await r.bridge.hostReachable(HOST)
            expect(r.sshO().length).toBe(1)
            rmSync(join(r.box.root, 'forward-fail'))
            r.clock.now += REMOTE_API_RETRY_MS
            await r.bridge.hostReachable(HOST)
            expect(r.sshO().length).toBe(2)
            expect(r.bridge.status(HOST)?.state).toBe('ready')
        } finally {
            done(r)
        }
    })

    test('a lost connection forgets the host: the next reachable tick forwards again', async () => {
        const r = rig()
        try {
            await r.bridge.hostReachable(HOST)
            r.bridge.hostLost(HOST)
            await r.bridge.hostReachable(HOST)
            expect(r.sshO().filter((line) => line.startsWith('ssh-O forward')).length).toBe(2)
        } finally {
            done(r)
        }
    })

    test('a host that is not an ssh destination is never dialled', async () => {
        const r = rig()
        try {
            await r.bridge.hostReachable('-oProxyCommand=touch /tmp/x')
            await r.bridge.hostReachable('bad host')
            expect(r.argv()).toEqual([])
        } finally {
            done(r)
        }
    })

    test('quitting cancels every forward and removes only the file this run wrote', async () => {
        const r = rig()
        try {
            await r.bridge.hostReachable(HOST)
            r.bridge.withdrawAll()
            await expect.poll(() => existsSync(r.discovery), { timeout: 5_000 }).toBe(false)
            await expect.poll(() => r.sshO().at(-1), { timeout: 5_000 }).toBe(`ssh-O cancel ${remoteForwardSpec(47821)} ${HOST}`)
        } finally {
            done(r)
        }
    })
})
