import { test, expect } from '@playwright/test'
import { EventEmitter } from 'node:events'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { InboxStore } from '../../src/main/InboxStore'
import { maskSecretLines } from '../../src/main/maskSecrets'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { phoneInbox, phoneOwnerMac, sentAnswers, type PhoneBell } from '../../src/main/phone/phoneInboxRows'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import type { HostReachView } from '../../src/shared/hostCatalog'
import type { PhoneInboxResponse } from '../../src/shared/phoneInbox'
import type { OwnerMac } from '../../src/shared/sharedCrons'
import type { InboxRow } from '../../src/shared/sharedInbox'
import type { Checklist } from '../../src/shared/types'

/**
 * T1030 — the Mac's inbox on the phone (decision 0009 amendment 2026-12-24), over a real PhoneServer, inbox store and
 * answer path: who may read and mark it, what of it leaves the Mac, where another Mac's row leads, the bell's count, and
 * an answer that never reached its bot sent again once. Fails on the code before: the routes answer 404.
 */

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
    const theirs: InboxRow[] = []
    const bell: PhoneBell = {
        rows: () => [...own.list(), ...theirs].sort((a, b) => b.at - a.at),
        markRead: (id) => {
            const row = theirs.find((entry) => entry.id === id && !entry.readAt)
            if (row) row.readAt = 9
            return !!row || !!own.markRead(id)
        },
        markAllRead: () => {
            own.markAllRead()
            for (const row of theirs) row.readAt ??= 9
        },
        clearRead: () => own.clearRead()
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
    return { store, own, theirs, inbox, api, lane, wakes, checklists, settled: () => done }
}

test.describe('T1030 phone inbox', () => {
    let it: ReturnType<typeof setup>
    let server: PhoneServer
    let devices: PhoneDevices
    let base = ''
    let data = ''
    const recorded: string[] = []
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
        data = fs.mkdtempSync(path.join(os.tmpdir(), 't1030-'))
        devices = new PhoneDevices(path.join(data, 'devices.json'))
        server = new PhoneServer({
            devices, push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined },
            tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null }, staticDir: data, onStateChange: () => undefined,
            statusPoller: { start: () => undefined, stop: () => undefined }, listSessions: () => ({ sessions: [], sessionFolders: [], needs: it.inbox.needs() }), sessionExists: () => false,
            conversation: {}, saveAttachment: () => ({ status: 'attached', path: '/tmp/x' }), maskLine: (text: string) => maskSecretLines([text], {}).lines[0],
            recordPhoneInput: (id: string, detail: string) => recorded.push(`${id} ${detail}`), terminals: {}, subscribeConversation: () => () => undefined, inbox: it.inbox,
            botQuestions: (name: string) => (name === 'scout' ? [] : null), botSentAnswers: (name: string) => sentAnswers(it.checklists(), () => ['scout']).filter((row) => row.bot === name)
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

    test('read: drive only, one, all, or the read ones dropped; the bell counts what is left', async () => {
        const drive = pairAs('drive')
        const watch = pairAs('watch')
        const id = ask('one')
        ask('two')
        it.theirs.push({ id: 'far', sessionId: 'sm', sessionName: 'Mini lead', kind: 'review', text: 'three', at: 1, createdAt: 1, client: '', owner: MINI })
        const needs = async (): Promise<number> => ((await (await fetch(`${base}/api/phone/sessions`, { headers: { cookie: drive.cookie } })).json()) as { needs: number }).needs
        expect(await needs()).toBe(3)
        for (const [cookie, status] of [[undefined, 401], [watch.cookie, 403]] as const) expect((await post('read', { all: true }, cookie)).status).toBe(status)
        expect((await post('read', { all: true }, drive.cookie, 'https://evil.example')).status).toBe(403)
        for (const bad of [{}, { id: 7 }, { all: false }, { id, all: true }, []]) expect((await post('read', bad, drive.cookie)).status, JSON.stringify(bad)).toBe(400)
        expect((await post('read', { id: 'nope' }, drive.cookie)).status).toBe(404)
        expect(await needs()).toBe(3)

        for (const which of [id, 'far', 'far']) expect((await post('read', { id: which }, drive.cookie)).status, 'a second tap says the same').toBe(200)
        expect(await needs()).toBe(1)
        const left = (await (await post('read', { clear: true }, drive.cookie)).json()) as PhoneInboxResponse
        expect(left.requests.map((row) => [row.text, !!row.readAt])).toEqual([['two', false], ['three', true]])
        await post('read', { all: true }, drive.cookie)
        expect(await needs()).toBe(0)
    })

    test('a device disconnected while its request is on the way marks nothing', async () => {
        const { cookie, id } = pairAs('drive')
        ask('one')
        const status = await new Promise<number | undefined>((resolve, reject) => {
            const body = JSON.stringify({ all: true })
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
        expect(it.inbox.needs(), 'only what can be acted on').toBe(1)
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
