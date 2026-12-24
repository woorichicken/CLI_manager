import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { InboxStore } from '../../src/main/InboxStore'
import { maskSecretLines } from '../../src/main/maskSecrets'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PhonePush } from '../../src/main/phone/PhonePush'
import { PhoneServer } from '../../src/main/phone/PhoneServer'

/**
 * T1031 — a session's new inbox request is an alert on the phone: also right after that session's «finished», never for
 * a repeat, never while the Mac is in use, without its link or a key. Fails on the code before: nothing is sent.
 */
const KEYS = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' }
const KEY = `sk-${'a1B2'.repeat(6)}`

test('T1031 a new request reaches the phone', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1031-'))
    const log = path.join(dir, 'push.log')
    process.env.CLIMANGER_TEST_USERDATA = dir
    process.env.CLIMANAGER_PHONE_PUSH_LOG = log
    const state = { now: 10_000_000, inUse: false }
    const push = new PhonePush({
        keysFile: path.join(dir, 'vapid.json'), subscriptionsFile: path.join(dir, 'push.json'), macInUse: () => state.inUse, now: () => state.now,
        session: (id) => (id === 'gone' ? null : { name: id === 'shell' ? 'Shell' : 'Shop', agent: id !== 'shell' })
    })
    push.subscribe({ endpoint: 'https://push.example/a', keys: KEYS }, 'tailscale:o')
    const server = new PhoneServer({
        devices: new PhoneDevices(path.join(dir, 'devices.json')), push, tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null }, staticDir: dir,
        onStateChange: () => undefined, statusPoller: { start: () => undefined, stop: () => undefined }, maskLine: (text: string) => maskSecretLines([text], {}).lines[0]
    } as never)
    const data: Record<string, unknown> = {}
    const inbox = new InboxStore({ get: (key) => data[key], set: (key, value) => void (data[key] = value) }, () => {}, (request) => server.inboxAsks(request))
    const sent = (): Array<{ title: string; body: string; url: string; tag: string }> =>
        fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line).payload) : []
    const ask = (text: string, sessionId = 's1') => inbox.add({ sessionId, kind: 'login', text, url: 'https://example.com/sign-in', client: 'x' })
    const titles = (): string[] => sent().map((entry) => entry.title)
    try {
        ask('before the phone server is on')
        expect(sent()).toEqual([])
        await server.apply({ enabled: true, port: 0 } as never)

        push.onStatus([{ sessionId: 's1', state: 'working' }])
        state.now += 9_000
        push.onStatus([{ sessionId: 's1', state: 'idle' }])
        state.now += 1_000
        const { request } = ask(`Sign in at https://example.com/x?y=1 with ${KEY}, ${'then go on '.repeat(12)}`)
        expect(titles()).toEqual(['Shop finished', 'Shop asks you'])
        const alert = sent()[1]
        expect(alert.body).toMatch(/^Sign in at \(link\) with \[REDACTED\], then go on/)
        expect(alert.body.length).toBeLessThanOrEqual(120)
        expect(JSON.stringify(sent())).not.toMatch(/example\.com|sk-/)
        expect(alert).toMatchObject({ url: '/?session=s1&view=chat', tag: `inbox-${request.id}` })
        expect(sent()[0].tag, 'a later alert of the session leaves the request on the phone').not.toBe(alert.tag)

        ask(request.text)
        expect(sent(), 'asked again, unread').toHaveLength(2)
        push.onStatus([{ sessionId: 's1', state: 'working' }])
        state.now += 9_000
        push.onStatus([{ sessionId: 's1', state: 'idle' }])
        expect(sent(), 'the turn that asked, ending').toHaveLength(2)
        ask('Another thing')
        ask('From a shell', 'shell')
        ask('Closed meanwhile', 'gone')
        expect(titles().slice(2)).toEqual(['Shop asks you', 'Shell asks you'])
        inbox.markRead(request.id)
        ask(request.text)
        expect(sent(), 'asked again after it was read').toHaveLength(5)

        state.inUse = true
        ask('While someone is at the Mac')
        expect(sent()).toHaveLength(5)
    } finally {
        server.stop()
        delete process.env.CLIMANAGER_PHONE_PUSH_LOG
        delete process.env.CLIMANGER_TEST_USERDATA
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
