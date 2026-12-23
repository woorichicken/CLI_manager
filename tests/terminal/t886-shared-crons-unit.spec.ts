import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { OwnerCalls } from '../../src/main/OwnerCalls'
import { RemoteControlApi } from '../../src/main/RemoteControlApi'
import { readOwnerCron, SharedCrons } from '../../src/main/SharedCrons'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import type { HostCatalog } from '../../src/main/HostCatalog'
import { CatalogNet, sharedItems } from './fixtures/host-catalog-net'
import { owner, type Owner } from './fixtures/owner-mac'

/**
 * T886 — decision 0034 slice 3: another Mac's Autocron job read, changed, made and its run opened from here. The owner is
 * a real API over a real job store, reached through the fake ssh; nothing of a job is kept on this side.
 */

test.describe('T886 another Mac\'s jobs', () => {
    let box: Sandbox
    let mini: Owner
    let shared: SharedCrons
    let shown: string[]
    let live: Set<string>
    let resumed: number
    let reachable: boolean
    let startMs: number
    let failing: RegExp | null

    test.beforeEach(async () => {
        box = sandbox({ tmux: false, apiForward: true })
        shown = []
        live = new Set(['opened-1'])
        resumed = 0
        reachable = true
        startMs = 0
        failing = null
        mini = await owner(box, {}, {
            background: {
                hiddenSessionIds: () => [], state: (id: string) => (live.has(id) ? { kind: 'idle', since: 1 } : { kind: 'gone' }), reveal: () => undefined, close: () => null, askPerson: () => undefined,
                resume: async (_conversation: unknown, quiet: boolean) => {
                    expect(quiet, 'no window comes forward on the owner').toBe(true)
                    resumed += 1
                    live.add(`resumed-${resumed}`)
                    return `resumed-${resumed}`
                }
            }
        }, { beforeOpen: () => new Promise((resolve) => setTimeout(resolve, startMs)) })
        const api = new RemoteControlApi({ sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'control'), thisMac: 'Book', timeoutMs: 8_000 })
        const calls = new OwnerCalls({
            hostOf: () => ({ host: { target: 'mini', hostId: 'h-mini', name: 'Mini' }, reachable, older: false }), nameOf: () => 'Mini', apiOn: () => true, readAgain: async () => true,
            call: (host, request) => failing?.test(request.path) ? Promise.reject(new Error('timed out')) : api.forward(host.target, host.name, { ...request, contentType: 'application/json', client: 'shared' })
        })
        shared = new SharedCrons({
            ask: (mac, request) => calls.ask(mac, request), read: (mac, route) => calls.read(mac, route), nameOf: () => 'Mini',
            show: async (_mac, id) => {
                shown.push(id)
                return live.has(id)
            }
        })
    })
    test.afterEach(async () => {
        await mini.stop()
        fs.rmSync(box.root, { recursive: true, force: true })
    })

    const made = async (): Promise<string> => {
        const answer = await shared.save('m', null, { name: 'Morning', schedule: '0 8 * * *', agent: 'claude', cwd: box.home, prompt: 'go\nthen stop' }, undefined)
        if (!answer.ok) throw new Error(answer.message)
        return answer.value.cron.id
    }

    test('made there, read whole, changed there; a view that is no longer true is refused', async () => {
        const id = await made()
        expect(mini.crons.list().map((job) => [job.id, job.name, job.createdBy])).toEqual([[id, 'Morning', 'shared@Book']])
        const read = await shared.detail('m', id)
        if (!read.ok) throw new Error(read.message)
        expect(read.value).toMatchObject({ cron: { prompt: 'go\nthen stop', cwd: box.home, enabled: true }, runs: [] })

        expect(await shared.save('m', id, { ...read.value.cron, name: 'Evening', schedule: '0 20 * * *' }, read.value.rev)).toMatchObject({ ok: true, value: { cron: { name: 'Evening' }, rev: expect.any(String) } })
        expect(mini.crons.list()[0]).toMatchObject({ name: 'Evening', schedule: '0 20 * * *', prompt: 'go\nthen stop' })
        for (const action of ['run', 'pause', 'remove']) {
            expect(await shared.act('m', id, action, read.value.rev), action).toMatchObject({ ok: false, message: expect.stringContaining('changed on Mini meanwhile') })
        }
        expect(mini.runs).toEqual([])
        const now = await shared.detail('m', id)
        if (!now.ok) throw new Error(now.message)
        // what a save answers is the job as it is there: the next press needs no other look
        const saved = await shared.save('m', id, { name: 'Night' }, now.value.rev)
        if (!saved.ok) throw new Error(saved.message)
        expect(await shared.act('m', id, 'pause', saved.value.rev)).toEqual({ ok: true, value: null })
        expect(mini.crons.list()[0].enabled).toBe(false)
        expect(await shared.save('m', id, { schedule: 'never' }, undefined)).toMatchObject({ ok: false, message: expect.stringMatching(/^Mini: schedule/) })
        expect(await shared.act('m', id, 'remove', undefined)).toEqual({ ok: true, value: null })
        expect(mini.crons.list()).toEqual([])
    })

    test('run there once; its session is shown here, and one closed when done is opened again there, once', async () => {
        const id = await made()
        expect(await shared.act('m', id, 'run', undefined)).toEqual({ ok: true, value: null })
        expect(mini.runs).toEqual([expect.stringMatching(/^Morning/)])
        const read = await shared.detail('m', id)
        if (!read.ok) throw new Error(read.message)
        expect(read.value.runs).toMatchObject([{ status: 'started', trigger: 'manual', sessionId: 'opened-1' }])
        const run = read.value.runs![0].id
        expect(await shared.openRun('m', id, run)).toEqual({ ok: true, value: 'opened-1' })
        expect(await shared.openRun('m', id, 'someone-elses')).toMatchObject({ ok: false })

        live.delete('opened-1')
        expect(await shared.openRun('m', id, run)).toMatchObject({ ok: false, message: expect.stringContaining('no conversation was kept') })
        mini.crons.updateRun(run, { closedAt: 5, conversation: { agent: 'claude', id: '00000000-0000-4000-8000-000000000001', cwd: box.home, name: 'Morning' } })
        expect(await Promise.all([shared.openRun('m', id, run), shared.openRun('m', id, run)])).toEqual([{ ok: true, value: 'resumed-1' }, { ok: true, value: 'resumed-1' }])
        expect(resumed).toBe(1)
        expect(shown).toEqual(['opened-1', 'resumed-1', 'resumed-1'])
        // closed again and opened again, from the view of the first time
        for (let again = 2; again < 4; again++) {
            live.clear()
            mini.crons.updateRun(run, { closedAt: again, conversation: { agent: 'claude', id: '00000000-0000-4000-8000-000000000001', cwd: box.home, name: 'Morning' } })
            expect(await shared.openRun('m', id, run)).toEqual({ ok: true, value: `resumed-${again}` })
        }
    })

    test('a run whose agent is slow to come up is not waited for; a refusal still comes back', async () => {
        const id = await made()
        startMs = 4_000
        const asked = Date.now()
        expect(await shared.act('m', id, 'run', undefined)).toEqual({ ok: true, value: null })
        expect(Date.now() - asked).toBeLessThan(3_500)
        expect(await shared.act('m', id, 'run', undefined), 'one at a time').toMatchObject({ ok: true })
        await expect.poll(() => mini.crons.runs().map((run) => run.status), { timeout: 8_000 }).toContain('started')
        expect(mini.runs, 'started once').toHaveLength(1)
    })

    test('what a Mac did not say is not «none»', async () => {
        const id = await made()
        failing = /\/(runs|bots|loops)$/
        const read = await shared.detail('m', id)
        expect(read).toMatchObject({ ok: true, value: { cron: { name: 'Morning' }, runs: null } })
        expect(await shared.choices('m')).toMatchObject({ ok: true, value: { bots: null, loops: null } })
        failing = /\/workspaces$/
        expect(await shared.choices('m')).toMatchObject({ ok: false })
    })

    test('off: nothing is sent; ids and actions are checked before a path is made of them', async () => {
        const id = await made()
        reachable = false
        expect(await shared.act('m', id, 'pause', undefined)).toMatchObject({ ok: false, message: expect.stringMatching(/nothing was changed/) })
        expect(await shared.detail('m', id)).toMatchObject({ ok: false, message: 'Mini can\'t be reached.' })
        reachable = true
        for (const [mac, cron, action] of [['m', '../bots', 'run'], ['m', id, 'constructor'], ['m', id, 'open'], [5, id, 'run'], ['m', null, 'run']]) {
            expect(await shared.act(mac, cron, action, undefined)).toEqual({ ok: false, message: 'Not a job.' })
        }
        expect(mini.crons.list()[0].enabled).toBe(true)
    })

    test('an answer that is not a job is not shown as one', () => {
        const good = { id: 'a', name: 'n', schedule: '* * * * *', enabled: true, mode: 'new', prompt: 'p', missed: { policy: 'once', withinMinutes: 5 } }
        expect(readOwnerCron(good)).toMatchObject({ id: 'a', lastRun: null, nextRunAt: null, createdBy: '' })
        for (const bad of [null, 'x', {}, { ...good, id: '../a' }, { ...good, mode: 'shell' }, { ...good, missed: null }, { ...good, enabled: 'yes' }]) expect(readOwnerCron(bad), JSON.stringify(bad)).toBeNull()
    })
})

test('T886 a Mac listed twice is reached by the name that answers; an older app is said to be one; one pass over the config', async () => {
    const net = new CatalogNet()
    try {
        const mini = net.add('mini', { items: sharedItems('mini', { crons: 1, items: 0 }) })
        const old = net.add('old', { items: sharedItems('old', { crons: 1, items: 0 }), before34: true })
        const book = net.add('book')
        book.hosts.push({ target: 'mini', hostId: 'h-a', name: 'Mini' }, { target: 'mini', hostId: 'h-b', name: 'Mini by address' })
        net.link('book', 'old')
        for (let i = 0; i < 3; i++) await net.round()
        const catalog = book.catalog as unknown as HostCatalog
        const failing = net.exchange.bind(net)
        net.exchange = async (from, host, request) => {
            if (host.hostId === 'h-a') throw new Error('timed out')
            return failing(from, host, request)
        }
        await net.round()
        const macs = new Map(catalog.otherMacs().map((mac) => [mac.name, mac]))
        expect(macs.get(mini.name)).toMatchObject({ direct: true, reachable: true, older: false, hostIds: ['h-a', 'h-b'] })
        expect(catalog.hostOf(macs.get('mini')!.id)?.host.hostId).toBe('h-b')
        expect(macs.get(old.name)).toMatchObject({ reachable: true, older: true })

        let reads = 0
        const hosts = book.hosts
        Object.defineProperty(book, 'hosts', { get: () => ((reads += 1), hosts) })
        catalog.otherMacs()
        expect(reads, 'however many Macs').toBeLessThanOrEqual(2)
    } finally {
        net.close()
    }
})

test('T886 an app that is closed runs no jobs: its Mac is not reached for them, though its terminals still answer', async () => {
    const net = new CatalogNet()
    try {
        const mini = net.add('mini', { items: sharedItems('mini', { crons: 1, items: 0 }) })
        const book = net.add('book')
        net.link('book', 'mini')
        for (let i = 0; i < 3; i++) await net.round()
        const catalog = book.catalog as unknown as HostCatalog
        expect(catalog.otherMacs()).toMatchObject([{ name: 'mini', direct: true, reachable: true, asOf: null }])
        const answered = net.now
        const told = book.itemsTold

        mini.appClosed = true
        await net.round()
        expect(net.view('book', 'mini')?.unreachable, 'its sessions are still there').toBe(false)
        expect(catalog.otherMacs()).toMatchObject([{ reachable: false, asOf: answered }])
        expect(book.itemsTold, 'the windows are told').toBe(told + 1)
        await net.round()
        expect(book.itemsTold, 'once').toBe(told + 1)

        mini.appClosed = false
        await net.round()
        expect(catalog.otherMacs()).toMatchObject([{ reachable: true, asOf: null }])
        expect(book.itemsTold).toBeGreaterThan(told + 1)
    } finally {
        net.close()
    }
})
