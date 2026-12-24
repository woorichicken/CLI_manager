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

let done: () => void = () => undefined
test.afterEach(() => done())

async function phoneOn(before: (ask: (text: string) => unknown, sent: () => unknown[]) => void = () => undefined, realTimer = false) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1031-'))
    const log = path.join(dir, 'push.log')
    process.env.CLIMANGER_TEST_USERDATA = dir
    process.env.CLIMANAGER_PHONE_PUSH_LOG = log
    const state = { now: 10_000_000, inUse: false }
    const waiting: Array<{ run: () => void; at: number }> = []
    const pass = (ms: number): void => {
        state.now += ms
        for (const entry of [...waiting].filter(({ at }) => at <= state.now)) {
            waiting.splice(waiting.indexOf(entry), 1)
            entry.run()
        }
    }
    const push = new PhonePush({
        keysFile: path.join(dir, 'vapid.json'), subscriptionsFile: path.join(dir, 'push.json'), macInUse: () => state.inUse, now: () => state.now,
        ...(realTimer ? {} : { later: (run: () => void, ms: number) => {
            const entry = { run, at: state.now + ms }
            waiting.push(entry)
            return () => void waiting.splice(waiting.indexOf(entry), 1)
        } }),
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
    done = () => {
        server.stop()
        delete process.env.CLIMANAGER_PHONE_PUSH_LOG
        delete process.env.CLIMANGER_TEST_USERDATA
        fs.rmSync(dir, { recursive: true, force: true })
    }
    before(ask, sent)
    await server.apply({ enabled: true, port: 0 } as never)
    return { push, state, waiting, pass, sent, ask, titles }
}

test('T1031 a new request reaches the phone: right after a «finished», not on a repeat, not while the Mac is in use', async () => {
    const { push, state, pass, sent, ask, titles } = await phoneOn((early, alerts) => {
        early('before the phone server is on')
        expect(alerts()).toEqual([])
    })
    push.onStatus([{ sessionId: 's1', state: 'working' }])
    pass(9_000)
    push.onStatus([{ sessionId: 's1', state: 'idle' }])
    pass(1_000)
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

    ask('From a shell', 'shell')
    ask('Closed meanwhile', 'gone')
    expect(titles().slice(2)).toEqual(['Shell asks you'])

    pass(61_000)
    state.inUse = true
    ask('While someone is at the Mac')
    state.inUse = false
    ask('And after they left')
    expect(sent().slice(3).map((entry) => entry.body), 'one that was not told holds nothing back').toEqual(['And after they left'])
})

test('T1031 within its minute the end of the turn is not told, a question on the screen is', async () => {
    const { push, pass, ask, titles } = await phoneOn()
    ask('Sign in, please')
    push.onStatus([{ sessionId: 's1', state: 'working' }])
    pass(9_000)
    push.onStatus([{ sessionId: 's1', state: 'idle' }])
    push.onStatus([{ sessionId: 's1', state: 'waiting', question: 'Overwrite it?' }])
    expect(titles()).toEqual(['Shop asks you', 'Shop needs you'])
})

test('T1031 thirty requests in a row are two alerts, and what waits goes with its session or the phone', async () => {
    const { push, waiting, pass, sent, ask } = await phoneOn()
    const bodies = (): string[] => sent().map((entry) => entry.body)
    for (let n = 1; n <= 30; n++) {
        ask(`progress ${n}`)
        pass(1_000)
    }
    expect(bodies()).toEqual(['progress 1'])
    pass(30_000)
    expect(sent().slice(1)).toEqual([{ title: 'Shop asks you', body: '29 more requests', url: '/?session=s1&view=chat', tag: 'inbox-more-s1' }])
    ask('right after that')
    expect(bodies(), 'the line of the rest counts as an alert too').toHaveLength(2)
    pass(60_000)
    expect(bodies().slice(2)).toEqual(['1 more request'])
    pass(60_000)
    ask('later')
    ask('waits')
    ask('from another', 'shell')
    ask('waits too', 'shell')
    expect(bodies().slice(3)).toEqual(['later', 'from another'])
    expect(waiting).toHaveLength(2)
    push.forgetSession('s1')
    expect(waiting).toHaveLength(1)
    push.dropWaitingAsks()
    expect(waiting).toEqual([])
    pass(61_000)
    expect(bodies()).toHaveLength(5)
})

test('T1031 the wait for the rest runs on a real timer', async () => {
    const { state, sent, ask } = await phoneOn(undefined, true)
    ask('first')
    state.now += 59_950
    ask('second')
    expect(sent()).toHaveLength(1)
    await expect.poll(() => sent().map((entry) => entry.body)).toEqual(['first', '1 more request'])
})

test('T1031 an address without its scheme is left out of the alert too', async () => {
    const { sent, ask } = await phoneOn()
    ask('Open app.example.com/login?code=abc123, www.example.com or localhost:3000/a, then read notes.md and v1.62')
    expect(sent()[0].body).toBe('Open (link) (link) or (link) then read notes.md and v1.62')
})
