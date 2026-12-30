import { test, expect } from '@playwright/test'
import os from 'os'
import path from 'path'
import { Duplex } from 'stream'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { PTY_DAEMON_PROTOCOL } from '../../src/main/ptyDaemon/protocol'

const SPAWN = { file: '', args: [], cwd: '~', cols: 80, rows: 24, env: {} }

function otherMac(): { on: boolean; mute: boolean; asked: string[]; client: PtyDaemonClient; drop: () => void } {
    const mac = { on: false, mute: false, asked: [] as string[], client: null as unknown as PtyDaemonClient, drop: () => {} }
    const open = (): Duplex => {
        const up = mac.on
        const answer = (m: { t: string; rid?: number }): object | null => {
            mac.asked.push(m.t)
            if (m.t === 'hello') return { t: 'hello', ok: true, protocol: PTY_DAEMON_PROTOCOL, pid: 1, generation: 'g', features: [] }
            if (m.t === 'list') return { t: 'reply', rid: m.rid, ok: true, terminals: [] }
            if (m.t === 'spawn') return mac.mute ? null : { t: 'reply', rid: m.rid, ok: true, pid: 7 }
            return m.rid === undefined ? null : { t: 'reply', rid: m.rid, ok: false, error: 'unknown' }
        }
        const pipe = new Duplex({
            read: () => undefined,
            write: (chunk, _encoding, done) => {
                if (up) for (const line of String(chunk).split('\n').filter(Boolean)) {
                    const reply = answer(JSON.parse(line))
                    if (reply) pipe.push(JSON.stringify(reply) + '\n')
                }
                done()
            }
        })
        mac.drop = () => pipe.destroy()
        if (!up) setImmediate(() => pipe.destroy(new Error('ssh: Connection refused')))
        return pipe
    }
    const paths = ptyDaemonPaths(path.join(os.tmpdir(), 't1810-none'))
    mac.client = new PtyDaemonClient(paths, { execPath: '/usr/bin/false', entry: 'none', version: '0' } as never, { transport: { describe: 'other', open } })
    return mac
}

test('T1810 another Mac that a list reached again starts a terminal at once', async () => {
    const mac = otherMac()
    try {
        await expect(mac.client.attach('s')).rejects.toThrow('Connection refused')
        mac.on = true
        expect(await mac.client.list()).toEqual([])
        expect(mac.client.connected).toBe(true)
        expect(await mac.client.attach('s')).toBeNull()
        expect((await mac.client.spawn({ id: 's', ...SPAWN } as never)).pid).toBe(7)
    } finally {
        mac.client.disconnect()
    }
})

test('T1810 a connected host that never answered a new terminal is still not asked for the next one, also after its connection came back', async () => {
    const mac = otherMac()
    mac.on = mac.mute = true
    const real = globalThis.setTimeout
    globalThis.setTimeout = ((run: () => void, ms = 0) => real(run, ms === 10_000 ? 50 : ms)) as typeof setTimeout
    try {
        await expect(mac.client.spawn({ id: 'a', ...SPAWN } as never)).rejects.toThrow()
        expect(await mac.client.list()).toEqual([])
        await expect(mac.client.spawn({ id: 'b', ...SPAWN } as never)).rejects.toThrow()
        mac.drop()
        await expect.poll(() => mac.client.connected).toBe(false)
        expect(await mac.client.list()).toEqual([])
        await expect(mac.client.spawn({ id: 'c', ...SPAWN } as never)).rejects.toThrow()
        mac.on = false
        mac.drop()
        await expect.poll(() => mac.client.connected).toBe(false)
        await expect(mac.client.attach('s')).rejects.toThrow('Connection refused')
        mac.on = true
        expect(await mac.client.list()).toEqual([])
        await expect(mac.client.spawn({ id: 'd', ...SPAWN } as never)).rejects.toThrow()
        expect(mac.asked.filter((t) => t === 'spawn')).toHaveLength(1)
    } finally {
        globalThis.setTimeout = real
        mac.client.disconnect()
    }
})

test('T1810 a silent host that a kept terminal reached again is asked for a new one at once', async () => {
    const mac = otherMac()
    mac.on = mac.mute = true
    const real = globalThis.setTimeout
    globalThis.setTimeout = ((run: () => void, ms = 0) => real(run, ms === 10_000 ? 50 : ms)) as typeof setTimeout
    try {
        await expect(mac.client.spawn({ id: 'a', ...SPAWN } as never)).rejects.toThrow()
        mac.drop()
        await expect.poll(() => mac.client.connected).toBe(false)
        mac.mute = false
        expect(await mac.client.attach('s')).toBeNull()
        expect((await mac.client.spawn({ id: 'b', ...SPAWN } as never)).pid).toBe(7)
    } finally {
        globalThis.setTimeout = real
        mac.client.disconnect()
    }
})
