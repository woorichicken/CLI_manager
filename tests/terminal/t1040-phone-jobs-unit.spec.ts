import { test, expect } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import { SharedCrons } from '../../src/main/SharedCrons'
import { CronService, type CronServiceDeps } from '../../src/main/CronService'
import { CRON_RUNS_KEY, CRONS_KEY, CronStore } from '../../src/main/CronStore'
import { phoneOwnerMac } from '../../src/main/phone/phoneInboxRows'
import type { HostReachView } from '../../src/shared/hostCatalog'
import type { PhoneJobsDeps } from '../../src/main/phone/phoneJobs'
import type { CronRun, CronView } from '../../src/shared/autocron'
import type { PhoneJobDetail, PhoneJobsResponse } from '../../src/shared/phoneJobs'
import type { OwnerMac } from '../../src/shared/sharedCrons'
import type { SharedCron } from '../../src/shared/sharedWork'

/**
 * T1040 — Autocron's routes for the phone (decision 0009 amendment 2026-12-24) on a real PhoneServer with devices paired
 * in a temp folder: every Mac's jobs masked and without a folder; one job whole, or the copy and why while its Mac does
 * not answer; run, pause and resume by drive devices only, on the job as it was read, one press done once, and an answer
 * that was lost never called done.
 */

const RUN = (id: string, extra: Partial<CronRun> = {}): CronRun => ({ id, cronId: 'own-1', plannedAt: 1_000, at: 1_000, trigger: 'scheduled', status: 'started', missedCount: 0, ...extra })
const own = (extra: Partial<CronView> = {}): CronView => ({
    id: 'own-1', name: 'Morning SECRET-name', enabled: true, schedule: '0 8 * * *', mode: 'new', agent: '/opt/private-folder/bin/claude --x SECRET-flag', cwd: '/Users/someone/private-folder',
    prompt: 'first line\nkey SECRET-prompt', missed: { policy: 'once', withinMinutes: 60 }, createdAt: 1, updatedAt: 1, createdBy: 'app', nextRunAt: 9_000,
    lastRun: RUN('r2', { status: 'failed', note: 'no SECRET-note', sessionId: 'live' }), ...extra
})
const shared = (extra: Partial<SharedCron> = {}): SharedCron => ({
    kind: 'cron', id: 'far-1', rev: 'a'.repeat(16), name: 'Far job', about: 'Hands out the far work', summarized: true, enabled: true, schedule: '0 9 * * *', mode: 'new', runs: 'claude', folder: 'work-folder', tidy: false,
    prompt: 'a cut prompt', createdBy: 'app', nextRunAt: 5_000, lastRun: { at: 2_000, status: 'started', trigger: 'manual', note: null, sessionId: 'far-session' }, problem: null, ...extra
})
const mac = (extra: Partial<OwnerMac> = {}): OwnerMac => ({ id: 'mini', name: 'Mini', hostIds: ['h-mini'], direct: true, reachable: true, older: false, asOf: null, ...extra })

test.describe('T1040 phone server: Autocron', () => {
    let server: PhoneServer
    let base = ''
    let data = ''
    let devices: PhoneDevices
    let jobs: PhoneJobsDeps
    let ownJobs: CronView[]
    let macs: OwnerMac[]
    let acted: unknown[]
    let recorded: Array<[string, string]>
    let listed: string[]
    let lists: number
    let hosts: Array<Partial<HostReachView>>
    let answer: () => ReturnType<PhoneJobsDeps['act']>
    let drive: { cookie: string; id: string }
    let watch: { cookie: string; id: string }

    const pairAs = (role: 'drive' | 'watch', label: string): { cookie: string; id: string } => {
        const paired = devices.pair(devices.startPairing(role).code, label)
        if ('error' in paired) throw new Error(paired.error)
        return { cookie: `climanager_phone=${paired.token}`, id: paired.device.id }
    }
    const get = (route: string, cookie?: string, headers: Record<string, string> = {}) => fetch(`${base}${route}`, { headers: { ...(cookie ? { cookie } : {}), ...headers } })
    const post = (route: string, body: unknown, cookie?: string, origin = base) =>
        fetch(`${base}${route}`, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), origin, 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) })
    const said = async (res: Response): Promise<[number, string]> => [res.status, ((await res.json()) as { error?: string; status?: string }).error ?? 'done']
    let n = 0
    const press = (): string => `press-${String(++n).padStart(8, '0')}`

    test.beforeEach(async () => {
        data = fs.mkdtempSync(path.join(os.tmpdir(), 't1040-'))
        devices = new PhoneDevices(path.join(data, 'devices.json'))
        ownJobs = [own()]
        macs = [mac()]
        acted = []
        recorded = []
        answer = async () => ({ ok: true, value: null })
        listed = ['live']
        lists = 0
        hosts = [{ hostId: 'h-mini', name: 'Mini', phoneUrl: 'https://mini.tail1.ts.net/', rows: [] }]
        jobs = {
            around: () => ({
                listed: new Set(listed), stored: new Set(['live', 'undrawn']),
                macOf: (owner) => phoneOwnerMac(owner, hosts as HostReachView[], [{ url: 'https://mini.tail1.ts.net/', name: 'Mini', enabled: true, self: false, fromTailscale: true }])
            }),
            own: () => ownJobs,
            others: () => ({ macs, items: [{ owner: 'mini', item: shared() }, { owner: 'mini', item: shared({ id: 'far-odd', name: 'Odd', lastRun: { at: 1, status: 'exploded', trigger: 'x', note: null, sessionId: null } }) }] }),
            detail: async (macId, id) => {
                if (macId === null) {
                    const cron = ownJobs.find((job) => job.id === id)
                    return cron ? { ok: true, value: { cron, runs: [RUN('r2', { note: 'no SECRET-note', status: 'failed', sessionId: 'live' }), RUN('r1', { sessionId: 'ended' }), RUN('r0', { sessionId: 'live', closedAt: 5 })], rev: 'rev-1' } } : { ok: false, message: 'gone' }
                }
                return { ok: true, value: { cron: own({ id, name: 'Far job', prompt: 'the whole far prompt' }), runs: [RUN('f1', { sessionId: 'far-session' }), RUN('f0', { sessionId: 'live' })], rev: 'far-rev' } }
            },
            act: (...args) => {
                acted.push(args)
                return answer()
            }
        }
        server = new PhoneServer({
            devices,
            push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined },
            tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null },
            staticDir: data,
            onStateChange: () => undefined,
            statusPoller: { start: () => undefined, stop: () => undefined },
            listSessions: () => {
                lists++
                return { sessions: [], sessionFolders: [] }
            },
            sessionExists: (id: string) => id === 'live',
            conversation: {},
            saveAttachment: () => ({ status: 'attached', path: '/tmp/x' }),
            maskLine: (text: string) => text.replace(/SECRET[-\w]*/g, '[REDACTED]'),
            recordPhoneInput: (id: string, detail: string) => recorded.push([id, detail]),
            terminals: {},
            subscribeConversation: () => () => undefined,
            jobs
        } as never)
        base = `http://127.0.0.1:${(await server.apply({ enabled: true, port: 0 } as never)).port}`
        drive = pairAs('drive', 'Phone')
        watch = pairAs('watch', 'Watcher')
    })
    test.afterEach(() => {
        server.stop()
        fs.rmSync(data, { recursive: true, force: true })
    })

    test('the list: every Mac\'s jobs, masked, without a folder, to watch and drive alike', async () => {
        expect((await get('/api/phone/jobs')).status).toBe(401)
        for (const headers of [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }] as Array<Record<string, string>>) expect((await get('/api/phone/jobs', watch.cookie, headers)).status).toBe(403)
        const res = await get('/api/phone/jobs', watch.cookie)
        expect(res.status).toBe(200)
        const text = await res.text()
        expect(text).not.toMatch(/SECRET|private-folder|work-folder/)
        const { jobs: rows } = JSON.parse(text) as PhoneJobsResponse
        expect(rows.map((job) => [job.mac?.name ?? null, job.id])).toEqual([[null, 'own-1'], ['Mini', 'far-1'], ['Mini', 'far-odd']])
        expect(rows[0]).toEqual({
            id: 'own-1', mac: null, name: 'Morning [REDACTED]', about: null, enabled: true, schedule: '0 8 * * *', mode: 'new', runs: 'claude --x [REDACTED]', tidy: false, nextRunAt: 9_000, problem: null,
            lastRun: { id: 'r2', at: 1_000, status: 'failed', trigger: 'scheduled', note: 'no [REDACTED]', session: { id: 'live', where: 'here' } }
        })
        expect(rows[1].mac).toEqual({ id: 'mini', name: 'Mini', reachable: true, url: 'https://mini.tail1.ts.net/', readOnly: null })
        expect(rows[1].lastRun).toEqual({ id: null, at: 2_000, status: 'started', trigger: 'manual', note: null, session: { id: 'far-session', where: 'there' } })
        // a status this build does not know is no run it can name
        expect(rows[2].lastRun).toBeNull()
    })

    test('one job: whole and masked, its runs newest first and where each session is', async () => {
        const detail = (await (await get('/api/phone/jobs/here/own-1', watch.cookie)).json()) as PhoneJobDetail
        expect(detail).toMatchObject({ prompt: 'first line\nkey [REDACTED]', rev: 'rev-1', copyOnly: null })
        expect(detail.history!.map((run) => [run.id, run.session?.where])).toEqual([['r2', 'here'], ['r1', 'closed'], ['r0', 'closed']])
        const far = (await (await get('/api/phone/jobs/mini/far-1', watch.cookie)).json()) as PhoneJobDetail
        expect([far.prompt, far.rev, far.job.mac?.name]).toEqual(['the whole far prompt', 'far-rev', 'Mini'])
        // a session of the Mini that this Mac shows too opens here
        expect(far.history!.map((run) => run.session?.where)).toEqual(['there', 'here'])
        for (const route of ['here/nope', 'nobody/far-1', 'mini/own-1', 'here/%E0%A4', '%E0%A4/own-1', `here/${encodeURIComponent('Morning SECRET-name')}`]) {
            expect((await get(`/api/phone/jobs/${route}`, drive.cookie)).status, route).toBe(404)
        }
        ownJobs = [own({ mode: 'attach', agent: undefined, loopProjectId: 'loop-id' }), own({ id: 'own-2', mode: 'bot', agent: undefined, bot: 'scout', task: 'tidy', prompt: '' })]
        const { jobs: rows } = (await (await get('/api/phone/jobs', drive.cookie)).json()) as PhoneJobsResponse
        expect(rows.slice(0, 2).map((job) => [job.runs, job.tidy, job.lastRun?.session ?? null])).toEqual([['', false, null], ['scout', true, { id: 'live', where: 'here' }]])
    })

    test('a session the sidebar leaves out is not called closed; a Mac with no listed session still has its phone page', async () => {
        const detail = jobs.detail
        jobs.detail = async (...args) => {
            const answered = await detail(...args)
            return answered.ok ? { ok: true, value: { ...answered.value, runs: [RUN('u', { sessionId: 'undrawn' }), RUN('e', { sessionId: 'ended' }), RUN('c', { sessionId: 'undrawn', closedAt: 4 })] } } : answered
        }
        const wheres = async (route: string): Promise<unknown[]> => ((await (await get(`/api/phone/jobs/${route}`, drive.cookie)).json()) as PhoneJobDetail).history!.map((run) => run.session?.where)
        expect(await wheres('here/own-1')).toEqual(['unlisted', 'closed', 'closed'])
        expect(await wheres('mini/far-1')).toEqual(['there', 'there', 'closed'])
        // the Mac has no row in the session list (its only session is a background one)
        const mini = async () => ((await (await get('/api/phone/jobs', drive.cookie)).json()) as PhoneJobsResponse).jobs[1].mac
        expect((await mini())?.url).toBe('https://mini.tail1.ts.net/')
        hosts = [{ hostId: 'h-mini', name: 'Mini', phoneUrl: '', rows: [] }]
        expect(await mini()).toMatchObject({ url: null, why: 'Turn on Phone in Settings on Mini to open its sessions from here.' })
    })

    test('a job that is not there: deleted is said only of one that was', async () => {
        const why = async (route: string): Promise<[string, string]> => {
            const { error, message } = (await (await get(`/api/phone/jobs/${route}`, drive.cookie)).json()) as { error: string; message: string }
            return [error, message]
        }
        expect(await why('here/own-9')).toEqual(['unknown_job', 'This job was deleted on the Mac.'])
        expect(await why('mini/far-9')).toEqual(['unknown_job', 'This job is no longer in Mini\'s list.'])
        macs = []
        expect(await why('mini/far-1')).toEqual(['unknown_mac', 'This Mac no longer lists the Mac this job is on. The job may still run there.'])
        expect(((await (await post('/api/phone/jobs/mini/far-1/run', { rev: 'x', press: press() }, drive.cookie)).json()) as { error: string }).error).toBe('unknown_mac')
    })

    test('looking at the jobs makes no session list, and reads the store as often for sixteen jobs as for one', async () => {
        for (const route of ['', '/here/own-1', '/mini/far-1']) expect((await get(`/api/phone/jobs${route}`, watch.cookie)).status).toBe(200)
        expect(lists).toBe(0)

        const readsFor = (count: number): { list: number; one: number } => {
            let reads = 0
            const made = Array.from({ length: count }, (_, index) => ({ ...own(), id: `api-${index}`, name: `Job ${index}`, createdBy: 'clim' }))
            const kept: Record<string, unknown> = { [CRONS_KEY]: made, [CRON_RUNS_KEY]: made.map((job) => RUN(`run-${job.id}`, { cronId: job.id })) }
            const store = new CronStore({
                get: (key) => {
                    reads++
                    return kept[key]
                }, set: () => undefined
            })
            const service = new CronService({ store, loops: () => ({ projects: [], sessions: [] }), apiOn: () => ++reads > 0 } as unknown as CronServiceDeps)
            expect(service.views().map((job) => job.lastRun?.id)).toEqual(made.map((job) => `run-${job.id}`))
            const list = reads
            reads = 0
            expect(service.withRuns('api-0')).toMatchObject({ cron: { id: 'api-0', lastRun: { id: 'run-api-0' } }, runs: [{ id: 'run-api-0' }] })
            expect(service.withRuns('Job 0')).toBeNull()
            return { list, one: reads - 1 }
        }
        // the jobs, their runs, the API's switch
        expect(readsFor(16)).toEqual({ list: 3, one: 3 })
        expect(readsFor(1)).toEqual({ list: 3, one: 3 })
    })

    test('a Mac that does not answer: the copy, why, and nothing asked of it', async () => {
        let asked = 0
        const detail = jobs.detail
        jobs.detail = (...args) => {
            asked++
            return detail(...args)
        }
        macs = [mac({ name: 'node-01', displayName: 'Mini', reachable: false, asOf: Date.now() })]
        const off = (await (await get('/api/phone/jobs/mini/far-1', drive.cookie)).json()) as PhoneJobDetail
        expect(off.copyOnly).toContain('Can\'t reach Mini · as of ')
        expect(off.job.mac).toMatchObject({ name: 'Mini', reachable: false, readOnly: off.copyOnly })
        expect([off.job.about, off.summarized], 'a written summary is shown as one').toEqual(['Hands out the far work', true])
        expect([off.prompt, off.history, off.job.lastRun?.at, asked]).toEqual(['a cut prompt', null, 2_000, 0])
        macs = [mac()]
        jobs.detail = async () => ({ ok: false, message: 'Mini did not answer.' })
        const late = (await (await get('/api/phone/jobs/mini/far-1', drive.cookie)).json()) as PhoneJobDetail
        expect([late.copyOnly, late.history, late.job.mac?.readOnly]).toEqual(['Mini did not answer.', null, null])
        macs = [mac({ older: true })]
        const { jobs: rows } = (await (await get('/api/phone/jobs', drive.cookie)).json()) as PhoneJobsResponse
        expect(rows[1].mac?.readOnly).toContain('older CLI Manager')
        macs = [mac({ direct: false })]
        expect(((await (await get('/api/phone/jobs', drive.cookie)).json()) as PhoneJobsResponse).jobs[1].mac?.readOnly).toContain('Remote hosts')
    })

    test('run, pause, resume: drive only, on the job as it was read, noted on its session', async () => {
        const route = '/api/phone/jobs/here/own-1/run'
        expect(await said(await post(route, { rev: 'rev-1', press: press() }, watch.cookie))).toEqual([403, 'view_only'])
        expect((await post(route, { rev: 'rev-1', press: press() })).status).toBe(401)
        expect((await post(route, { rev: 'rev-1', press: press() }, drive.cookie, 'https://evil.example')).status).toBe(403)
        for (const body of [{}, { rev: 'rev-1' }, { press: press() }, { rev: 3, press: press() }, { rev: 'rev-1', press: 'short' }, 'not json']) expect(await said(await post(route, body, drive.cookie)), JSON.stringify(body)).toEqual([400, 'bad_request'])
        for (const gone of ['here/nope', 'nobody/far-1', 'here/%E0%A4', `here/${encodeURIComponent('Morning SECRET-name')}`]) expect(await said(await post(`/api/phone/jobs/${gone}/run`, { rev: 'rev-1', press: press() }, drive.cookie)), gone).toEqual([404, gone.startsWith('nobody') ? 'unknown_mac' : 'unknown_job'])
        expect((await get(route, drive.cookie)).status).toBe(404)
        expect((await post('/api/phone/jobs/here/own-1/delete', { rev: 'rev-1', press: press() }, drive.cookie)).status).toBe(404)
        expect(acted).toEqual([])

        for (const action of ['run', 'pause', 'resume']) expect(await said(await post(`/api/phone/jobs/here/own-1/${action}`, { rev: 'rev-1', press: press() }, drive.cookie))).toEqual([200, 'done'])
        expect(await said(await post('/api/phone/jobs/mini/far-1/pause', { rev: 'far-rev', press: press() }, drive.cookie))).toEqual([200, 'done'])
        expect(acted).toEqual([[null, 'own-1', 'run', 'rev-1'], [null, 'own-1', 'pause', 'rev-1'], [null, 'own-1', 'resume', 'rev-1'], ['mini', 'far-1', 'pause', 'far-rev']])
        // another Mac's session is not in this one's log, and no name or prompt is
        expect(recorded).toEqual([['live', 'ran its Autocron job now'], ['live', 'paused its Autocron job'], ['live', 'resumed its Autocron job']])
    })

    test('one press is done once, however often it arrives; refusals and lost answers are told apart', async () => {
        let finish: () => void = () => undefined
        answer = () => new Promise((resolve) => (finish = () => resolve({ ok: true, value: null })))
        const body = { rev: 'rev-1', press: press() }
        const both = [post('/api/phone/jobs/here/own-1/run', body, drive.cookie), post('/api/phone/jobs/here/own-1/run', body, drive.cookie)]
        await expect.poll(() => acted.length).toBe(1)
        await new Promise((resolve) => setTimeout(resolve, 200))
        finish()
        for (const res of await Promise.all(both)) expect(res.status).toBe(200)
        expect((await post('/api/phone/jobs/here/own-1/run', body, drive.cookie)).status).toBe(200)
        expect([acted.length, recorded.length]).toEqual([1, 1])
        // the same press from another device is another press
        answer = async () => ({ ok: true, value: null })
        expect((await post('/api/phone/jobs/here/own-1/run', body, pairAs('drive', 'Second').cookie)).status).toBe(200)
        expect(acted.length).toBe(2)

        recorded.length = 0
        const tell = async (): Promise<[number, string]> => said(await post('/api/phone/jobs/mini/far-1/run', { rev: 'x', press: press() }, drive.cookie))
        answer = async () => ({ ok: false, changed: true, message: 'It was changed.' })
        expect(await tell()).toEqual([409, 'changed'])
        answer = async () => ({ ok: false, message: 'Mini can\'t be reached — nothing was changed.' })
        expect(await tell()).toEqual([409, 'refused'])
        answer = async () => ({ ok: false, unknown: true, message: 'No answer came back.' })
        expect(await tell()).toEqual([504, 'unknown'])
        expect(recorded).toEqual([])
        // SharedCrons says which it was
        const calls = (why: 'unknown' | 'changed' | 'unreachable') => new SharedCrons({ ask: async () => ({ ok: false, why, message: why }), read: async () => ({ ok: true, body: null }), show: async () => true, nameOf: () => 'Mini' }).act('mini', 'far-1', 'run', 'x')
        expect(await calls('unknown')).toEqual({ ok: false, message: 'unknown', unknown: true })
        expect(await calls('changed')).toEqual({ ok: false, message: 'changed', changed: true })
        expect(await calls('unreachable')).toEqual({ ok: false, message: 'unreachable' })
    })

    test('a device disconnected while its press is on the way runs nothing', async () => {
        const late = pairAs('drive', 'Lost')
        const url = new URL(base)
        const status = await new Promise<number>((resolve, reject) => {
            const text = JSON.stringify({ rev: 'rev-1', press: press() })
            const req = http.request({ host: url.hostname, port: url.port, method: 'POST', path: '/api/phone/jobs/here/own-1/run', headers: { cookie: late.cookie, origin: base, 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } }, (res) => {
                res.resume()
                resolve(res.statusCode ?? 0)
            })
            req.on('error', reject)
            req.write(text.slice(0, 5))
            setTimeout(() => {
                devices.revoke(late.id)
                req.end(text.slice(5))
            }, 200)
        })
        expect(status).toBe(401)
        expect(acted).toEqual([])
    })
})
