import { test, expect } from '@playwright/test'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import * as phoneServer from '../../src/main/phone/PhoneServer'

/**
 * T350 — the phone server's port taken by another program (fb-1205b, lead's decision), without Electron.
 *
 * The state's `error` — what Settings › Phone shows under the switch — is one line a person can act on, not Node's
 * «listen EADDRINUSE: address already in use 127.0.0.1:47830». A real socket holds the port; `apply` reports it,
 * leaves the server off, and starts once the port is free again. Other errors keep their message.
 */

const { PhoneServer } = phoneServer

function deps(dataDir: string): never {
    return {
        devices: new PhoneDevices(path.join(dataDir, 'devices.json')),
        push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined },
        tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null },
        staticDir: dataDir,
        onStateChange: () => undefined,
        statusPoller: { start: () => undefined, stop: () => undefined },
        listSessions: () => ({ sessions: [] }),
        sessionExists: () => false,
        conversation: { subscribe: () => undefined, unsubscribe: () => undefined },
        saveAttachment: () => ({ status: 'attached', path: '/tmp/x' }),
        maskLine: (text: string) => text,
        recordPhoneInput: () => undefined,
        terminals: {},
        subscribeConversation: () => () => undefined
    } as never
}

test('another program on the port: one line naming the port, the server stays off, and starts once it is free', async () => {
    const holder = net.createServer()
    await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve))
    const port = (holder.address() as net.AddressInfo).port
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 't350-'))
    const server = new PhoneServer(deps(dataDir))
    try {
        const taken = await server.apply({ enabled: true, port })
        expect(taken.running).toBe(false)
        expect(taken.error).toBe(`Port ${port} is in use by another program — quit it, or set another port (phone.port in config.json), then turn Phone on again.`)
        expect(taken.error).not.toMatch(/EADDRINUSE|listen /)
        await new Promise<void>((resolve) => holder.close(() => resolve()))
        const free = await server.apply({ enabled: true, port })
        expect(free.running).toBe(true)
        expect(free.error).toBeUndefined()
    } finally {
        await server.stop()
        if (holder.listening) holder.close()
        fs.rmSync(dataDir, { recursive: true, force: true })
    }
})

test('the words for each failure: in use names the port; anything else keeps its message', () => {
    const phoneListenError = (phoneServer as unknown as Record<string, unknown>).phoneListenError as ((error: unknown, port: number) => string) | undefined
    expect(typeof phoneListenError).toBe('function')
    const inUse = Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:47830'), { code: 'EADDRINUSE' })
    expect(phoneListenError!(inUse, 47830)).toBe('Port 47830 is in use by another program — quit it, or set another port (phone.port in config.json), then turn Phone on again.')
    const denied = Object.assign(new Error('listen EACCES: permission denied 127.0.0.1:80'), { code: 'EACCES' })
    expect(phoneListenError!(denied, 80)).toBe('listen EACCES: permission denied 127.0.0.1:80')
    expect(phoneListenError!('boom', 1)).toBe('boom')
})
