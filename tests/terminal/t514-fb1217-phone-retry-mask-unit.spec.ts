import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import { maskSecretLines } from '../../src/main/maskSecrets'
import type { ConversationSnapshot } from '../../src/shared/conversation'

/**
 * T514 — fb-1217 W2 review P1: the retry a Chat shows (b9d3e230) comes off the terminal screen, so the phone gets its
 * reason masked like every other screen line it is sent — the key and the Mac's home folder never leave the Mac, on a
 * view-only device and a device that can type alike, with or without a question card on screen. The attempt stays.
 * A real PhoneServer and paired devices in a temp folder; the conversation is a synthetic snapshot.
 */

const HOME = '/Users/t514-person'
const secret = (): string => ['sk', 'ant', 'api03', 'T514abcdefghijklmnopqrstuvwxyz0123456789'].join('-')
const REASON = (): string => `Connection refused (x-api-key: ${secret()}) reading ${HOME}/project/.env`

function snapshot(withPrompt: boolean): ConversationSnapshot {
    return {
        sessionId: 's1',
        agent: 'claude',
        turns: [],
        totalTurns: 0,
        truncated: false,
        working: true,
        prompt: withPrompt
            ? { kind: 'select', question: 'Go on?', context: [], options: [{ number: 1, label: 'Yes', selected: true }], signature: 'f'.repeat(64) } as never
            : null,
        queued: [],
        meta: null,
        revision: 1,
        retry: { reason: REASON(), attempt: 6, of: 10 }
    }
}

test.describe('T514 phone: the retry reason is masked', () => {
    let server: PhoneServer
    let base = ''
    let devices: PhoneDevices
    let withPrompt = false
    const pairAs = (role: 'drive' | 'watch', label: string): string => {
        const { code } = devices.startPairing(role)
        const paired = devices.pair(code, label)
        if ('error' in paired) throw new Error(paired.error)
        return `climanager_phone=${paired.token}`
    }

    test.beforeAll(async () => {
        const data = fs.mkdtempSync(path.join(os.tmpdir(), 't514-server-'))
        devices = new PhoneDevices(path.join(data, 'devices.json'))
        server = new PhoneServer({
            devices,
            push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined },
            tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null },
            staticDir: data,
            onStateChange: () => undefined,
            statusPoller: { start: () => undefined, stop: () => undefined },
            listSessions: () => ({ sessions: [], sessionFolders: [] }),
            sessionExists: (id: string) => id === 's1',
            conversation: { getConversation: async () => snapshot(withPrompt) },
            saveAttachment: () => ({ status: 'attached', path: '/tmp/x' }),
            maskLine: (text: string) => maskSecretLines([text], { homeDir: HOME, username: 't514-person' }).lines[0] ?? '',
            recordPhoneInput: () => undefined,
            terminals: {},
            subscribeConversation: () => () => undefined
        } as never)
        base = `http://127.0.0.1:${(await server.apply({ enabled: true, port: 0 } as never)).port}`
    })
    test.afterAll(() => server.stop())

    for (const role of ['watch', 'drive'] as const) {
        for (const prompt of [false, true]) {
            test(`${role} device, ${prompt ? 'a question on screen' : 'no question'}: no key, no home folder; the attempt stays`, async () => {
                withPrompt = prompt
                const cookie = pairAs(role, `T514 ${role}`)
                const res = await fetch(`${base}/api/phone/chat/s1/conversation`, { headers: { cookie, origin: base } })
                expect(res.status).toBe(200)
                const raw = await res.text()
                expect(raw).not.toContain(secret())
                expect(raw).not.toContain(HOME)
                const body = JSON.parse(raw) as ConversationSnapshot
                expect(body.retry?.attempt).toBe(6)
                expect(body.retry?.of).toBe(10)
                expect(body.retry?.reason).toContain('Connection refused')
                expect(body.prompt === null).toBe(!prompt)
            })
        }
    }
})
