import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import WebSocket from 'ws'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PhoneServer } from '../../src/main/phone/PhoneServer'

/**
 * T1044 — a session Autocron opened in the background is closed after ten quiet minutes unless a person has it. Words
 * sent from the phone, in the Chat or the terminal, make it theirs; reading it does not, nor does a view-only device.
 */
test.describe('T1044 phone: writing into a background session keeps it', () => {
    let server: PhoneServer
    let base = ''
    let data = ''
    let kept: string[]
    let typed: string[]
    let drive = ''
    let watch = ''

    test.beforeEach(async () => {
        data = fs.mkdtempSync(path.join(os.tmpdir(), 't1044-'))
        const devices = new PhoneDevices(path.join(data, 'devices.json'))
        const pairAs = (role: 'drive' | 'watch'): string => {
            const paired = devices.pair(devices.startPairing(role).code, role)
            if ('error' in paired) throw new Error(paired.error)
            return `climanager_phone=${paired.token}`
        }
        kept = []
        typed = []
        server = new PhoneServer({
            devices,
            push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined },
            tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null },
            staticDir: data,
            onStateChange: () => undefined,
            statusPoller: { start: () => undefined, stop: () => undefined },
            listSessions: () => ({ sessions: [], sessionFolders: [] }),
            sessionExists: (id: string) => id === 'background',
            conversation: { getConversation: async () => ({ turns: [] }), send: async () => ({ status: 'sent' }), interrupt: async () => ({ status: 'stopped' }) },
            maskLine: (text: string) => text,
            recordPhoneInput: () => undefined,
            personWrites: (id: string) => kept.push(id),
            terminals: {
                attachRemote: async () => ({ snapshot: '', cols: 80, rows: 24, detach: () => undefined }),
                writeInput: (_id: string, text: string) => typed.push(text) > 0,
                events: { on: () => () => undefined, off: () => undefined, onExit: () => () => undefined, onResize: () => () => undefined }
            }
        } as unknown as ConstructorParameters<typeof PhoneServer>[0])
        drive = pairAs('drive')
        watch = pairAs('watch')
        const state = await server.apply({ enabled: true, port: 0 } as Parameters<PhoneServer['apply']>[0])
        base = `http://127.0.0.1:${state.port}`
    })
    test.afterEach(async () => {
        await server.apply({ enabled: false, port: 0 } as Parameters<PhoneServer['apply']>[0])
        fs.rmSync(data, { recursive: true, force: true })
    })

    const post = (action: string, cookie: string) =>
        fetch(`${base}/api/phone/chat/background/${action}`, { method: 'POST', headers: { cookie, origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'go on' }) })

    test('a Chat message keeps it; reading, Stop and a view-only device do not', async () => {
        expect((await fetch(`${base}/api/phone/chat/background/conversation`, { headers: { cookie: drive } })).status).toBe(200)
        expect((await post('interrupt', drive)).status).toBe(200)
        expect((await post('send', watch)).status).toBe(403)
        expect(kept).toEqual([])
        expect((await post('send', drive)).status).toBe(200)
        expect(kept).toEqual(['background'])
    })

    test('typing in the terminal keeps it, asked once however many keys', async () => {
        const socket = new WebSocket(`${base.replace('http', 'ws')}/api/phone/terminal?session=background`, { headers: { cookie: drive, origin: base } })
        await new Promise((resolve, reject) => {
            socket.once('open', resolve)
            socket.once('error', reject)
        })
        expect(kept).toEqual([])
        for (const data of ['l', 's', '\r']) socket.send(JSON.stringify({ type: 'input', data }))
        await expect.poll(() => typed.join('')).toBe('ls\r')
        expect(kept).toEqual(['background'])
        socket.close()
    })
})
