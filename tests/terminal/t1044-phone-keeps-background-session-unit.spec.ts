import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import WebSocket from 'ws'
import { HostSessionKeeper, type HostOfSession } from '../../src/main/HostSessionKeeper'
import type { OwnerCallResult, OwnerRequest } from '../../src/main/OwnerCalls'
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

test.describe('T1044 a background session of another Mac is kept there', () => {
    let host: HostOfSession | null
    let calls: string[]
    let kept: string[]
    let notKept: string[]
    let jobs: OwnerCallResult
    /** `/v1/crons/<job>/runs`, by job. */
    let ownRuns: Record<string, OwnerCallResult>
    let opened: OwnerCallResult
    let now: number
    let keeper: HostSessionKeeper
    const answer = (body: unknown): OwnerCallResult => ({ ok: true, body })
    const run = (extra: Record<string, unknown> = {}) => ({ id: 'run-1', cronId: 'job-1', sessionId: 'far', status: 'started', ...extra })

    test.beforeEach(() => {
        host = { macId: 'mini', name: 'Mini', hidden: true }
        calls = []
        kept = []
        notKept = []
        now = 1_000
        jobs = answer({ crons: [{ id: 'job-1', mode: 'new' }, { id: 'job-bot', mode: 'bot' }], runs: [run({ id: 'other', sessionId: 'else' }), run()] })
        opened = answer({ sessionId: 'far' })
        ownRuns = {}
        keeper = make()
    })

    const make = (): HostSessionKeeper =>
        new HostSessionKeeper({
            hostOf: () => host,
            read: async (mac, route) => {
                calls.push(`GET ${mac} ${route}`)
                const job = /^\/v1\/crons\/([^/]+)\/runs$/.exec(route)?.[1]
                return job ? ownRuns[job] ?? answer({ runs: [] }) : jobs
            },
            ask: async (mac, request: OwnerRequest) => {
                calls.push(`${request.method} ${mac} ${request.path} ${JSON.stringify(request.body)}`)
                return opened
            },
            kept: (id) => kept.push(id),
            notKept: (_id, why, sure) => notKept.push(sure ? why : `unsure: ${why}`)
        }, () => now)

    test('its run is opened there once, however often it is written into', async () => {
        await Promise.all([keeper.written('far'), keeper.written('far'), keeper.written('far')])
        now += 3_600_000
        await keeper.written('far')
        expect(calls).toEqual(['GET mini /v1/crons', 'POST mini /v1/crons/job-1/open {"runId":"run-1"}'])
        expect([kept, notKept]).toEqual([['far'], []])
    })

    test('its run is found however many runs came after it, in the job\'s own list', async () => {
        const others = Array.from({ length: 100 }, (_, i) => run({ id: `newer-${i}`, cronId: 'job-2', sessionId: `s-${i}` }))
        jobs = answer({ crons: [{ id: 'job-2', mode: 'new' }, { id: 'job-bot', mode: 'bot' }, { id: 'job-1', mode: 'new' }], runs: others })
        ownRuns = { 'job-2': answer({ runs: others }), 'job-1': answer({ runs: [run({ id: 'last', sessionId: 'else' }), run()] }) }
        await keeper.written('far')
        expect(calls).toEqual(['GET mini /v1/crons', 'GET mini /v1/crons/job-2/runs', 'GET mini /v1/crons/job-1/runs', 'POST mini /v1/crons/job-1/open {"runId":"run-1"}'])
        expect([kept, notKept]).toEqual([['far'], []])

        kept.length = 0
        keeper = make()
        ownRuns['job-1'] = { ok: false, why: 'unreachable', message: 'Mini stopped answering.' }
        await keeper.written('far')
        expect([kept, notKept], 'not found with a list unread: that is the reason').toEqual([[], ['Mini stopped answering.']])

        // away: the jobs left are not asked, each would wait as long; one job refused is no reason to stop
        ownRuns = { 'job-2': { ok: false, why: 'unreachable', message: 'Mini did not answer.' }, 'job-1': answer({ runs: [run()] }) }
        calls.length = 0
        await keeper.written('far')
        expect(calls).toEqual(['GET mini /v1/crons', 'GET mini /v1/crons/job-2/runs'])
        ownRuns['job-2'] = { ok: false, why: 'refused', message: 'Mini: gone' }
        await keeper.written('far')
        expect(kept).toEqual(['far'])
        keeper = make()

        calls.length = 0
        host = { macId: 'mini', name: 'Mini', hidden: false }
        await keeper.written('far')
        expect(calls, 'a session not known to be hidden costs one read').toEqual(['GET mini /v1/crons'])
    })

    test('a session of this Mac asks nobody, and one that is no background run is left alone and asked about rarely', async () => {
        host = null
        await keeper.written('here')
        expect(calls).toEqual([])
        host = { macId: 'mini', name: 'Mini', hidden: false }
        for (const runs of [[], [run({ closedAt: 5 })], [run({ cronId: 'job-bot' })]]) {
            jobs = answer({ crons: [{ id: 'job-1', mode: 'new' }, { id: 'job-bot', mode: 'bot' }], runs })
            now += 120_000
            calls.length = 0
            await keeper.written('far')
            await keeper.written('far')
            expect(calls).toEqual(['GET mini /v1/crons'])
        }
        expect([kept, notKept]).toEqual([[], []])
        // written into before its run was recorded there: found a minute later
        jobs = answer({ crons: [{ id: 'job-1', mode: 'new' }], runs: [run()] })
        now += 60_000
        await keeper.written('far')
        expect(kept).toEqual(['far'])
    })

    test('a session not known to be a run is doubted aloud once, while its Mac is still asked each time', async () => {
        host = { macId: 'mini', name: 'Mini', hidden: false }
        jobs = { ok: false, why: 'unreachable', message: 'Mini can\'t be reached.' }
        for (let i = 0; i < 3; i++) await keeper.written('far')
        host = { macId: null, name: 'Mini', hidden: false }
        await keeper.written('far')
        expect(calls).toEqual(['GET mini /v1/crons', 'GET mini /v1/crons', 'GET mini /v1/crons'])
        expect(notKept).toEqual(['unsure: Mini can\'t be reached.'])
        host = { macId: 'mini', name: 'Mini', hidden: false }
        jobs = answer({ crons: [{ id: 'job-1', mode: 'new' }], runs: [run()] })
        opened = { ok: false, why: 'refused', message: 'no' } as OwnerCallResult
        await keeper.written('far')
        expect(notKept.slice(1), 'it is a run: said for certain').toEqual(['no'])
    })

    test('a Mac that is older, away or silent is said so, and asked again with the next words', async () => {
        const refused = (message: string): OwnerCallResult => ({ ok: false, why: 'unreachable', message })
        jobs = refused('Mini can\'t be reached.')
        await keeper.written('far')
        jobs = answer('not jobs')
        await keeper.written('far')
        jobs = answer({ crons: [], runs: [] })
        await keeper.written('far')
        host = { macId: null, name: 'Mini', hidden: true }
        await keeper.written('far')
        host = { macId: 'mini', name: 'Mini', hidden: true }
        jobs = answer({ crons: [{ id: 'job-1', mode: 'new' }], runs: [run()] })
        opened = refused('Mini runs an older CLI Manager.')
        await keeper.written('far')
        expect(notKept).toEqual(['Mini can\'t be reached.', 'Mini answered something that is not its jobs.', 'Mini lists no run for it.', 'Mini has not answered yet.', 'Mini runs an older CLI Manager.'])
        expect(kept).toEqual([])
        opened = answer({ sessionId: 'far' })
        await keeper.written('far')
        expect(kept).toEqual(['far'])
    })
})
