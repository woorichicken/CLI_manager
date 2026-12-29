import { test, expect } from '@playwright/test'
import { EventEmitter } from 'node:events'
import fs from 'fs'
import http from 'http'
import Module from 'module'
import os from 'os'
import path from 'path'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { InboxStore } from '../../src/main/InboxStore'
import { SharedInbox } from '../../src/main/SharedInbox'
import { maskSecretLines } from '../../src/main/maskSecrets'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { phoneInbox, phoneOwnerMac, sentAnswers, type PhoneBell } from '../../src/main/phone/phoneInboxRows'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import type { HostReachView } from '../../src/shared/hostCatalog'
import type { PhoneSessionsResponse } from '../../src/shared/phone'
import type { PhoneInboxResponse } from '../../src/shared/phoneInbox'
import type { OwnerMac } from '../../src/shared/sharedCrons'
import type { InboxRow } from '../../src/shared/sharedInbox'
import type { SharedInbox as SharedItem } from '../../src/shared/sharedWork'
import type { Checklist } from '../../src/shared/types'

/**
 * T1030 — the Mac's inbox on the phone (decision 0009 amendment 2026-12-24), over a real PhoneServer, inbox store and
 * answer path: who may read and mark it, what of it leaves the Mac, where another Mac's row leads, what the bell's count costs, and
 * an answer that never reached its bot sent again once. Fails on the code before: the routes answer 404.
 */

/** phoneSetup registers its IPC with Electron as it is built. */
function loadPhoneSetup(): typeof import('../../src/main/phone/phoneSetup') {
    const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
    const real = loader._load
    loader._load = function (request, ...rest) {
        return request === 'electron' ? { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] }, powerMonitor: { getSystemIdleTime: () => 0 } } : real.call(this, request, ...rest)
    }
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('../../src/main/phone/phoneSetup')
    } finally {
        loader._load = real
    }
}

const KEY = `sk-${'a1B2'.repeat(6)}`
const ROUTE = '/api/phone/inbox'
const MINI: OwnerMac = { id: 'm', name: 'Mini', hostIds: ['h-mini', 'h-mini2'], direct: true, reachable: true, older: false, asOf: null }
const host = (hostId: string, phoneUrl?: string): HostReachView => ({ hostId, target: 'mini', name: 'Mini', unreachable: false, asOf: null, rows: [], sessionIds: [], refusal: null, placed: [], ...(phoneUrl === undefined ? {} : { phoneUrl }) })
const macItem = (url: string, enabled = true) => ({ url, name: 'Mini', enabled, self: false, fromTailscale: true })
const PAGE = 'https://mini.tail1.ts.net/'

const memory = (data: Record<string, unknown> = {}) => ({ data, get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = structuredClone(value)) })

function setup() {
    const store = memory({ workspaces: [{ id: 'w', name: 'W', path: '/tmp/w', sessions: [{ id: 's1', name: 'Shop' }, { id: 'bot-1', name: 'scout', bot: 'scout' }] }] })
    const own = new InboxStore(store)
    const theirs: SharedItem[] = []
    const shared = new SharedInbox({ store, copies: () => theirs.map((item) => ({ owner: 'm', item })), macs: () => [MINI], ask: async () => ({ ok: true, body: {} }) as never })
    const rows = (): InboxRow[] => [...own.list(), ...shared.rows()].sort((a, b) => b.at - a.at)
    const bell: PhoneBell = {
        rows, unread: () => rows().filter((row) => !row.readAt).length,
        markSeen: (requests) => {
            shared.markSeen(requests)
            own.markSeen(requests)
        }
    }
    const quiet = new Proxy({}, { get: () => () => false })
    const wakes: string[] = []
    const lane: { wake: () => Promise<unknown> } = { wake: async () => ({ status: 'typed', sessionId: 'bot-1', promptSent: true }) }
    const api = new ControlApiService({
        store, terminals: Object.assign(new EventEmitter(), { events: new EventEmitter() }), mirror: quiet, broadcast: () => {}, hookStatus: () => null,
        relations: quiet, sessionFolders: { list: () => [] }, inbox: own, checklists: new ChecklistStore(store), remoteHosts: () => []
    } as unknown as ControlApiDeps)
    ;(api as unknown as { botService: () => unknown }).botService = () => ({
        requireBot: () => undefined, exists: () => true, list: () => [{ name: 'scout' }],
        wake: async (_name: string, line: string) => {
            const result = await lane.wake()
            wakes.push(line)
            return result
        }
    })
    let done: Promise<unknown> = Promise.resolve()
    const checklists = (): Checklist[] => (store.data.checklists as Checklist[] | undefined) ?? []
    const inbox = phoneInbox({
        bell, sessionNames: () => new Map([['s1', `Shop ${KEY}`]]), hosts: () => [host('h-mini', PAGE)], macs: () => [macItem(PAGE)], checklists, botNames: () => ['scout'],
        answer: ({ checklistId, itemId, text, askId }) => {
            try {
                api.answerChecklistItem(checklistId, itemId, text, 'phone', { itemId, ...(askId ? { askId } : {}) })
            } catch (error) {
                if (error instanceof ControlApiError) return { refused: { status: error.status, code: error.code, message: error.message } }
                throw error
            }
            done = api.startWakeAfterAnswer(checklistId, itemId, 'phone').done
            return { status: 'answered', bot: 'scout', n: 1, sessionId: 'bot-1' }
        }
    })
    return { store, own, theirs, bell, inbox, api, lane, wakes, checklists, settled: () => done }
}

test.describe('T1030 phone inbox', () => {
    let it: ReturnType<typeof setup>
    let server: PhoneServer
    let devices: PhoneDevices
    let base = ''
    let data = ''
    const recorded: string[] = []
    let questions: unknown[]
    let upNext: unknown[]
    const pairAs = (role: 'drive' | 'watch'): { cookie: string; id: string } => {
        const paired = devices.pair(devices.startPairing(role).code, role)
        if ('error' in paired) throw new Error(paired.error)
        return { cookie: `climanager_phone=${paired.token}`, id: paired.device.id }
    }
    const get = (cookie?: string, headers: Record<string, string> = {}) => fetch(base + ROUTE, { headers: { ...(cookie ? { cookie } : {}), ...headers } })
    const post = (route: string, body: unknown, cookie?: string, origin = base) =>
        fetch(`${base}${ROUTE}/${route}`, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const read = async (cookie: string): Promise<PhoneInboxResponse> => (await get(cookie)).json() as Promise<PhoneInboxResponse>

    test.beforeEach(async () => {
        it = setup()
        recorded.length = 0
        questions = []
        upNext = []
        data = fs.mkdtempSync(path.join(os.tmpdir(), 't1030-'))
        devices = new PhoneDevices(path.join(data, 'devices.json'))
        server = new PhoneServer({
            devices, push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined },
            tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null }, staticDir: data, onStateChange: () => undefined,
            statusPoller: { start: () => undefined, stop: () => undefined }, listSessions: () => ({ sessions: [], sessionFolders: [] }), sessionExists: () => false,
            conversation: {}, saveAttachment: () => ({ status: 'attached', path: '/tmp/x' }), maskLine: (text: string) => maskSecretLines([text], {}).lines[0],
            recordPhoneInput: (id: string, detail: string) => recorded.push(`${id} ${detail}`), terminals: {}, subscribeConversation: () => () => undefined, inbox: it.inbox,
            botQuestions: (name: string) => (name === 'scout' ? questions : null), botUpNext: () => upNext, botSentAnswers: (name: string) => sentAnswers(it.checklists(), () => ['scout']).filter((row) => row.bot === name)
        } as never)
        base = `http://127.0.0.1:${(await server.apply({ enabled: true, port: 0 } as never)).port}`
    })
    test.afterEach(() => {
        server.stop()
        fs.rmSync(data, { recursive: true, force: true })
    })
    const ask = (text: string, url?: string, at = Date.now()): string => it.own.add({ sessionId: 's1', kind: 'login', text, client: 'x', ...(url ? { url } : {}) }, at).request.id

    test('who reads it: drive and watch, from the page only', async () => {
        ask('Sign in')
        expect((await get()).status).toBe(401)
        for (const role of ['drive', 'watch'] as const) {
            const { cookie, id } = pairAs(role)
            expect((await get(cookie)).status, role).toBe(200)
            expect((await get(cookie, { origin: 'https://evil.example' })).status).toBe(403)
            expect((await get(cookie, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
            expect((await get(cookie, { 'sec-fetch-site': 'same-origin' })).status).toBe(200)
            devices.revoke(id)
            expect((await get(cookie)).status, `${role} revoked`).toBe(401)
        }
    })

    test('its words are masked, and only a web address without a key in it is given as a link', async () => {
        const { cookie } = pairAs('watch')
        ask(`Use ${KEY} to sign in`, 'https://example.com/a?b=1', 5)
        ask('app link', 'obsidian://open?vault=x', 4)
        ask('file', 'file:///Users/x/a.html', 3)
        ask('keyed', `https://example.com/?token=${KEY}`, 2)
        ask('plain', undefined, 1)
        const text = await (await get(cookie)).text()
        expect(text).not.toContain(KEY)
        const { requests } = JSON.parse(text) as PhoneInboxResponse
        expect(requests.map((row) => [row.text, row.url, row.linkHidden])).toEqual([
            ['Use [REDACTED] to sign in', 'https://example.com/a?b=1', undefined], ['app link', undefined, true], ['file', undefined, true], ['keyed', undefined, true], ['plain', undefined, undefined]
        ])
        expect(requests[0]).toMatchObject({ mac: null, sessionId: 's1', sessionName: 'Shop [REDACTED]', kind: 'login', at: 5 })
    })

    test('read: drive only, and only as the phone showed it — what came or was asked again since stays', async () => {
        const drive = pairAs('drive')
        const watch = pairAs('watch')
        const far = (id: string, at: number): SharedItem => ({ kind: 'inbox', id, rev: '0'.repeat(16), sessionId: 'sm', sessionName: 'Mini lead', wants: 'review', text: id, url: null, at, readAt: null })
        ask('one', undefined, 10)
        const again = ask('asked again', undefined, 11)
        it.theirs.push(far('far', 12), far('far again', 13))
        const seen = (await read(drive.cookie)).requests.map(({ id, at }) => ({ id, seenAt: at }))
        expect(seen).toHaveLength(4)
        // while the phone still shows those four
        ask('asked again', undefined, 20)
        ask('new', undefined, 21)
        it.theirs[1] = far('far again', 22)
        it.theirs.push(far('far new', 23))

        for (const [cookie, status] of [[undefined, 401], [watch.cookie, 403]] as const) expect((await post('read', { requests: seen }, cookie)).status).toBe(status)
        expect((await post('read', { requests: seen }, drive.cookie, 'https://evil.example')).status).toBe(403)
        for (const bad of [{}, { all: true }, { requests: [] }, { requests: 'x' }, { requests: [{ id: again }] }, { requests: [{ id: 7, seenAt: 1 }] }, { requests: [null] }])
            expect((await post('read', bad, drive.cookie)).status, JSON.stringify(bad)).toBe(400)
        expect(it.bell.unread()).toBe(6)

        for (let taps = 0; taps < 2; taps++) expect((await post('read', { requests: seen }, drive.cookie)).status).toBe(200)
        const unread = async (): Promise<string[]> => (await read(drive.cookie)).requests.filter((row) => !row.readAt).map((row) => row.text)
        expect(await unread()).toEqual(['far new', 'far again', 'new', 'asked again'])

        // Clear read: the two shown under Read, not one read elsewhere since
        const done = (await read(drive.cookie)).requests.filter((row) => row.readAt).map(({ id, at }) => ({ id, seenAt: at, clear: true }))
        expect(done.map((row) => row.id)).toContain('far')
        it.own.markRead(it.own.list().find((row) => row.text === 'new')!.id)
        expect((await post('read', { requests: done }, drive.cookie)).status).toBe(200)
        expect((await read(drive.cookie)).requests.map((row) => [row.text, !!row.readAt])).toEqual([['far new', false], ['far again', false], ['new', true], ['asked again', false]])
    })

    test('a link to the Mac itself is none for a phone, and a view-only phone gets none that may sign it in', async () => {
        const drive = pairAs('drive')
        const watch = pairAs('watch')
        const mac = ['http://localhost:3000/review', 'http://127.0.0.1:8080/', 'http://[::1]:5173/', 'http://0.0.0.0:3000/', 'https://junes-mac-mini.local/x', 'http://app.localhost/']
        const signIn = ['https://app.example.com/cb?code=abc123&state=x', 'https://app.example.com/auth/magic/Zx81', 'https://b.s3.amazonaws.com/a.pdf?X-Amz-Signature=0f9e', 'https://app.example.com/invite/42', 'https://app.example.com/reset?u=1']
        const plain = ['https://github.com/a/b/pull/12', 'https://www.coupang.com/np/login']
        for (const url of [...mac, ...signIn, ...plain]) ask(url.slice(0, 40), url)
        const written = 'Open app.example.com/cb?code=abc123 or https://app.example.com/invite/42, see https://github.com/a/b and climanager://session/1a2b3c4d'
        ask(written)
        const words = async (cookie: string): Promise<string | undefined> => (await read(cookie)).requests.find((row) => row.text.startsWith('Open '))?.text
        expect(await words(drive.cookie)).toBe(written)
        expect(await words(watch.cookie)).toBe('Open (link) or (link) see https://github.com/a/b and climanager://session/1a2b3c4d')
        const links = async (cookie: string): Promise<{ given: string[]; hidden: number }> => {
            const { requests } = await read(cookie)
            return { given: requests.flatMap((row) => row.url ?? []).sort(), hidden: requests.filter((row) => row.linkHidden).length }
        }
        expect(await links(drive.cookie)).toEqual({ given: [...signIn, ...plain].sort(), hidden: mac.length })
        expect(await links(watch.cookie)).toEqual({ given: [...plain].sort(), hidden: mac.length + signIn.length })
    })

    test('what signs in after the #, a login in the address or an app\'s own link does not reach a view-only phone, in a request or an answer', async () => {
        const drive = pairAs('drive')
        const watch = pairAs('watch')
        const secret = 'abc123'
        const hidden = [
            `https://app.example.com/#/reset?code=${secret}`, `https://app.example.com/#/invite/${secret}`, `https://app.example.com/cb#access_token=${secret}`,
            `https://app.example.com/#${secret}`, `https://sam:${secret}@app.example.com/x`, `app.example.com/#/invite/${secret}`, `slack://T0/magic-login/${secret}`
        ]
        for (const [i, url] of hidden.entries()) {
            ask(`Open ${url} now`, undefined, 100 + i)
            if (/^https/.test(url)) ask(`button ${i}`, url, 200 + i)
        }
        // an address the inbox takes with a space in it, or without its slashes
        for (const [i, url] of [`https://app.example.com/open?name=my doc&code=${secret}`, `https://app.example.com/a b#/reset?code=${secret}`, `https:sam:${secret}@app.example.com/x`].entries())
            ask(`button odd ${i}`, url, 250 + i)
        ask('See https://github.com/a/b/pull/12 and climanager://session/1a2b3c4d', 'https://github.com/a/b/pull/12', 300)
        questions = [{ text: 'Page', checklistTitle: 'Trip', question: `which?\n${hidden[0]}`, replies: [] }]
        upNext = [{ text: 'Page', checklistTitle: 'Trip', wait: `for ${hidden[1]}` }]
        it.store.data.checklists = [{
            id: 'c1', title: 'Trip', client: 'x', createdAt: 1, updatedAt: 1,
            items: [{ id: 'i1', text: 'Which page?', createdAt: 1, assignee: { kind: 'bot', name: 'scout' }, status: 'working', answer: { id: 'n', text: `this one\n${hidden[0]}`, at: 1, client: 'app', wake: { status: 'failed', resend: true, at: 1 } } }]
        }]

        const seen = await read(watch.cookie)
        expect(JSON.stringify(seen)).not.toContain(secret)
        expect(seen.requests.filter((row) => row.text.startsWith('Open ')).map((row) => row.text)).toEqual(hidden.map(() => 'Open (link) now'))
        const buttons = seen.requests.filter((row) => row.text.startsWith('button '))
        expect(buttons).toHaveLength(8)
        expect(buttons.map((row) => [row.url, row.linkHidden])).toEqual(buttons.map(() => [undefined, true]))
        expect(seen.requests.find((row) => row.text.startsWith('See '))).toMatchObject({ text: 'See https://github.com/a/b/pull/12 and climanager://session/1a2b3c4d', url: 'https://github.com/a/b/pull/12' })
        expect(seen.undelivered.map((row) => row.answer)).toEqual(['this one\n(link)'])

        const sheet = async (cookie: string) => (await fetch(`${base}/api/phone/bots/scout/questions`, { headers: { cookie } })).json() as Promise<{ questions: Array<{ question: string }>; upNext: Array<{ wait: string | null }>; sent: Array<{ answer: string }> }>
        const watched = await sheet(watch.cookie)
        expect([watched.questions[0].question, watched.upNext[0].wait, watched.sent[0].answer]).toEqual(['which?\n(link)', 'for (link)', 'this one\n(link)'])
        expect((await sheet(drive.cookie)).questions[0].question).toBe(`which?\n${hidden[0]}`)

        const typed = await read(drive.cookie)
        expect(typed.requests.find((row) => row.text === 'button 0')?.url, 'a phone that can type gets it whole').toBe(hidden[0])
        expect(typed.undelivered.map((row) => row.answer)).toEqual([`this one\n${hidden[0]}`])
    })

    test('a device disconnected while its request is on the way marks nothing', async () => {
        const { cookie, id } = pairAs('drive')
        ask('one')
        const status = await new Promise<number | undefined>((resolve, reject) => {
            const body = JSON.stringify({ requests: it.own.list().map(({ id, at }) => ({ id, seenAt: at })) })
            const req = http.request(`${base}${ROUTE}/read`, { method: 'POST', headers: { cookie, origin: base, 'content-type': 'application/json', 'content-length': body.length } }, (res) => {
                res.resume()
                resolve(res.statusCode)
            })
            req.on('error', reject)
            req.write(body.slice(0, 3))
            setTimeout(() => {
                devices.revoke(id)
                req.end(body.slice(3))
            }, 150)
        })
        expect(status).toBe(401)
        expect(it.own.unreadCount()).toBe(1)
    })

    test('another Mac\'s row leads to its phone page when the Mac order has it on, else says why not', () => {
        expect(phoneOwnerMac(MINI, [host('h-mini', PAGE)], [macItem(PAGE)])).toEqual({ id: 'm', name: 'Mini', reachable: true, url: PAGE })
        expect(phoneOwnerMac(MINI, [host('h-mini'), host('h-mini2', PAGE)], [macItem(PAGE)]).url, 'listed under two names').toBe(PAGE)
        expect(phoneOwnerMac({ ...MINI, hostIds: [] }, [host('mac:m', PAGE)], [macItem(PAGE)]).url, 'known through another Mac').toBe(PAGE)
        for (const [hosts, macs, why] of [
            [[host('h-mini', PAGE)], [macItem(PAGE, false)], 'Mac order'], [[host('h-mini', PAGE)], [], 'Mac order'], [[host('h-mini', '')], [macItem(PAGE)], 'Turn on Phone'],
            [[host('h-mini')], [macItem(PAGE)], 'Update CLI Manager'], [[], [macItem(PAGE)], 'does not know']
        ] as const) expect(phoneOwnerMac(MINI, hosts, macs)).toMatchObject({ url: null, why: expect.stringContaining(why) })
    })

    test('an answer its bot did not get: listed with why, and sent again once however often it is pressed', async () => {
        const drive = pairAs('drive')
        const watch = pairAs('watch')
        it.store.set('checklists', [{
            id: 'c1', title: 'Trip', client: 'x', createdAt: 1, updatedAt: 1, items: [
                { id: 'i1', text: 'Colour', createdAt: 1, assignee: { kind: 'bot', name: 'scout' }, status: 'needs_you', ask: { id: 'a1', text: 'Which?', replies: [], at: 1 } },
                { id: 'i2', text: 'Hidden bot', createdAt: 1, assignee: { kind: 'bot', name: 'hushed' }, status: 'working', answer: { id: 'n2', text: 'x', at: 1, client: 'app', wake: { status: 'failed', resend: true, at: 1 } } },
                { id: 'i3', text: 'A session', createdAt: 1, assignee: { kind: 'session', id: 's1' }, status: 'working', answer: { id: 'n3', text: 'x', at: 1, client: 'app', wake: { status: 'failed', resend: true, at: 1 } } },
                { id: 'i4', text: 'Maybe arrived', createdAt: 1, assignee: { kind: 'bot', name: 'scout' }, status: 'working', answer: { id: 'n4', text: 'x', at: 1, client: 'app', wake: { status: 'failed', note: 'typed', at: 1 } } }
            ]
        }])
        it.lane.wake = async () => { throw new ControlApiError(409, 'input_busy', 'its box has text') }
        it.api.answerChecklistItem('c1', 'i1', `use ${KEY}`, 'phone', { itemId: 'i1' })
        await it.api.startWakeAfterAnswer('c1', 'i1', 'phone').done

        const seen = await read(watch.cookie)
        const answerId = it.checklists()[0].items[0].answer!.id!
        expect(seen.undelivered).toEqual([{ answerId, checklistId: 'c1', checklistTitle: 'Trip', itemId: 'i1', n: 1, bot: 'scout', text: 'Colour', answer: 'use [REDACTED]', note: 'input_busy: its box has text' }])
        expect(seen.pending?.map((row) => [row.itemId, row.state])).toEqual([['i4', 'unconfirmed']])
        const sheet = (await (await fetch(`${base}/api/phone/bots/scout/questions`, { headers: { cookie: watch.cookie } })).json()) as { sent: Array<{ itemId: string; state: string; answer: string }> }
        expect(sheet.sent.map((row) => [row.itemId, row.state, row.answer])).toEqual([['i1', 'undelivered', 'use [REDACTED]'], ['i4', 'unconfirmed', 'x']])

        const which = { checklistId: 'c1', itemId: 'i1', answerId }
        expect((await post('send-again', which, watch.cookie)).status).toBe(403)
        expect((await post('send-again', { itemId: 'i1' }, drive.cookie)).status).toBe(400)
        for (const other of [{ ...which, answerId: 'older' }, { ...which, answerId: undefined }, { checklistId: 'c1', itemId: 'i2', answerId: 'n2' }, { checklistId: 'c1', itemId: 'i3', answerId: 'n3' }, { checklistId: 'c1', itemId: 'i4', answerId: 'n4' }, { ...which, itemId: 'gone' }])
            expect((await post('send-again', other, drive.cookie)).status, JSON.stringify(other)).toBe(409)

        let arrive: (value: unknown) => void = () => {}
        it.lane.wake = () => new Promise((resolve) => (arrive = resolve))
        const presses = await Promise.all([1, 2, 3].map(() => post('send-again', which, drive.cookie).then((res) => res.status)))
        expect(presses.sort()).toEqual([200, 409, 409])
        expect((await read(drive.cookie)).pending?.map((row) => [row.itemId, row.state])).toContainEqual(['i1', 'sending'])
        arrive({ status: 'typed', sessionId: 'bot-1', promptSent: true })
        await it.settled()
        expect(it.wakes).toEqual([`[Item #1 «Colour» answered] use ${KEY}`])
        expect((await post('send-again', which, drive.cookie)).status, 'it has arrived').toBe(409)
        expect((await read(drive.cookie)).undelivered).toEqual([])
        expect(recorded).toEqual(["bot-1 sent the answer to scout's question again (item #1)"])
    })
})

test('T1030 the count on the bell costs the list no read of the store', () => {
    const { setupPhone } = loadPhoneSetup()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1030-setup-'))
    try {
        const undelivered = { id: 'n', text: 'x', at: 1, client: 'app', wake: { status: 'failed', resend: true, at: 1 } }
        const data: Record<string, unknown> = {
            settings: {}, workspaces: [{ id: 'w', name: 'W', path: '/tmp/w', sessions: [{ id: 's1', name: 'Shop' }] }],
            checklists: [{ id: 'c1', title: 'Trip', client: 'x', createdAt: 1, updatedAt: 1, items: ['scout', 'hushed'].map((name) => ({ id: name, text: name, createdAt: 1, assignee: { kind: 'bot', name }, status: 'working', answer: undelivered })) }]
        }
        const poll = (bell: ((get: (key: string) => unknown) => PhoneBell) | undefined): { reads: string[]; needs: number | undefined } => {
            const reads: string[] = []
            const store = { get: (key: string) => (reads.push(key), structuredClone(data[key])), set: () => undefined }
            const phone = setupPhone({
                store, inbox: bell?.(store.get), userDataDir: dir, staticDir: dir, mask: {}, broadcast: () => undefined, recentSessions: () => [], sidebarSessionOrder: () => null, toldByApprovalAlerts: () => false, screenStatus: { states: () => [], follow: () => () => undefined },
                terminals: { hasTerminal: () => true }, mirror: { hasExited: () => false }, eventLog: {}, conversation: { onQueueChange: () => undefined },
                bots: { homes: () => [{ name: 'scout', home: '/tmp/scout', homeWorkspacePaths: [] }], checklists: () => store.get('checklists') ?? [] }
            } as never)
            reads.length = 0
            const { needs } = (phone.server as unknown as { deps: { listSessions(): PhoneSessionsResponse } }).deps.listSessions()
            return { reads, needs }
        }
        const without = poll(undefined)
        const bell = poll((get) => ({ rows: () => (get('inbox'), get('remoteHosts'), []), unread: () => 3, markSeen: () => undefined }))
        expect(without.reads.length, 'the harness counts them').toBeGreaterThan(3)
        expect(bell.reads).toEqual(without.reads)
        expect([without.needs, bell.needs]).toEqual([undefined, 4])
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
