import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { OwnerCalls } from '../../src/main/OwnerCalls'
import { RemoteControlApi } from '../../src/main/RemoteControlApi'
import { parseRemoteBotCrons } from '../../src/main/RemoteBots'
import { SharedCrons } from '../../src/main/SharedCrons'
import { SharedWorkRows } from '../../src/main/sharedWorkRows'
import type { CronView } from '../../src/shared/autocron'
import { readSharedItem } from '../../src/shared/sharedWork'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { owner, type Owner } from './fixtures/owner-mac'

/**
 * T1151 — the bot a job belongs to, between Macs: read, put on and taken off over a real API behind the fake ssh; a Mac
 * whose app does not keep it is told apart before anything is saved; and a job from such a Mac is a job without one.
 */

test.describe('T1151 the bot another Mac\'s job belongs to', () => {
    let box: Sandbox
    let mini: Owner
    let shared: SharedCrons
    /** The Mini's app is from before the field: its health does not list it, and what is sent of it is dropped. */
    let older: boolean
    let posts: string[]

    test.beforeEach(async () => {
        box = sandbox({ tmux: false, apiForward: true })
        older = false
        posts = []
        mini = await owner(box, {}, { bots: { exists: (name: string) => name === 'event', wake: () => Promise.reject(new Error('not to be woken')) } })
        const api = new RemoteControlApi({ sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'control'), thisMac: 'Book', timeoutMs: 8_000 })
        const calls = new OwnerCalls({
            hostOf: () => ({ host: { target: 'mini', hostId: 'h-mini', name: 'Mini' }, reachable: true, older: false }), nameOf: () => 'Mini', apiOn: () => true, readAgain: async () => true,
            call: async (host, request) => {
                if (request.method === 'POST') posts.push(request.path)
                const answer = await api.forward(host.target, host.name, { ...request, contentType: 'application/json', client: 'shared' })
                if (!older || !request.path.startsWith('/v1/health')) return answer
                const health = JSON.parse(answer.body.toString('utf8')) as { features: string[] }
                return { ...answer, body: Buffer.from(JSON.stringify({ ...health, features: health.features.filter((name) => name !== 'cron-owner-bot') })) }
            }
        })
        shared = new SharedCrons({ ask: (mac, request) => calls.ask(mac, request), read: (mac, route) => calls.read(mac, route), nameOf: () => 'Mini', show: async () => true })
    })
    test.afterEach(async () => {
        await mini.stop()
        fs.rmSync(box.root, { recursive: true, force: true })
    })

    const JOB = { name: 'event inbox', schedule: '0 8 * * *', agent: 'node /opt/inbox.mjs', prompt: 'check' }

    test('put on, kept by an edit that does not name it, taken off, and run without waking the bot', async () => {
        const made = await shared.save('m', null, { ...JOB, cwd: box.home, ownerBot: 'event' }, undefined)
        if (!made.ok) throw new Error(made.message)
        const id = made.value.cron.id
        expect(made.value.cron).toMatchObject({ mode: 'new', ownerBot: 'event' })
        expect(mini.crons.list()[0]).toMatchObject({ mode: 'new', ownerBot: 'event' })

        const edited = await shared.save('m', id, { mode: 'new', schedule: '0 9 * * *' }, made.value.rev)
        if (!edited.ok) throw new Error(edited.message)
        expect(edited.value.cron).toMatchObject({ mode: 'new', schedule: '0 9 * * *', ownerBot: 'event' })
        expect(await shared.act('m', id, 'run', edited.value.rev)).toEqual({ ok: true, value: null })
        expect(mini.runs).toHaveLength(1)

        expect(await shared.save('m', id, { ownerBot: 'gone' }, edited.value.rev)).toMatchObject({ ok: true, value: { cron: { ownerBot: 'gone', ownerBotMissing: true, enabled: true } } })
        expect(await shared.save('m', id, { ownerBot: null }, edited.value.rev)).toMatchObject({ ok: true })
        expect(mini.crons.list()[0]).not.toHaveProperty('ownerBot')
    })

    test('a Mac whose app does not keep it: said before anything is saved; without it the save goes through', async () => {
        older = true
        const refused = await shared.save('m', null, { ...JOB, cwd: box.home, ownerBot: 'event' }, undefined)
        expect(refused).toMatchObject({ ok: false, message: expect.stringMatching(/^Mini runs an older CLI Manager.*Nothing was saved/) })
        expect(posts, 'nothing was sent').toEqual([])
        expect(mini.crons.list()).toEqual([])

        const made = await shared.save('m', null, { ...JOB, cwd: box.home }, undefined)
        if (!made.ok) throw new Error(made.message)
        expect(await shared.save('m', made.value.cron.id, { name: 'renamed', ownerBot: 'event' }, made.value.rev)).toMatchObject({ ok: false })
        expect(mini.crons.list()[0].name).toBe('event inbox')
        expect(await shared.save('m', made.value.cron.id, { name: 'renamed', ownerBot: null }, made.value.rev)).toMatchObject({ ok: true })
        expect(mini.crons.list()[0].name).toBe('renamed')
    })

    test('a bot\'s jobs in another Mac\'s answer: woken or put under it, each with what it runs', () => {
        const job = (id: string, more: Record<string, unknown>) => ({ id, name: id, enabled: true, schedule: '0 8 * * *', prompt: 'go', nextRunAt: null, createdBy: 'app', lastRun: null, ...more })
        const crons = [
            job('wake', { mode: 'bot', bot: 'event' }),
            job('script', { mode: 'new', agent: 'node /opt/inbox.mjs', ownerBot: 'event', cwd: '/secret/folder' }),
            job('loop', { mode: 'attach', loopProjectId: 'l', ownerBot: 'event' }),
            job('others', { mode: 'new', agent: 'claude', ownerBot: 'contest' }),
            job('stray', { mode: 'bot', bot: 'contest', ownerBot: 'event' }),
            // from an app without the field, or not a job this one knows
            job('plain', { mode: 'new', agent: 'claude' }),
            job('odd', { mode: 'shell', ownerBot: 'event' }),
            job('number', { mode: 'new', ownerBot: 7 })
        ]
        const read = parseRemoteBotCrons({ crons }, 'event')
        expect(read.map((cron) => [cron.id, cron.mode, cron.agent])).toEqual([['wake', 'bot', undefined], ['script', 'new', 'node /opt/inbox.mjs'], ['loop', 'attach', undefined]])
        expect(JSON.stringify(read)).not.toContain('/secret/folder')
    })

    test('the copy other Macs keep names it, and is the same as before for a job without one', () => {
        const view = (more: Partial<CronView>): CronView => ({ id: 'c', name: 'n', enabled: true, schedule: '0 8 * * *', mode: 'new', agent: 'claude', cwd: '/x', prompt: 'p', missed: { policy: 'once', withinMinutes: 60 }, createdAt: 1, updatedAt: 1, createdBy: 'app', nextRunAt: null, lastRun: null, ...more })
        const rowOf = (cron: CronView) => new SharedWorkRows({
            crons: () => [cron], checklists: () => [], loops: () => ({ projects: [], sessions: [] }), loopRunning: () => false, inbox: () => [],
            names: () => ({ workspaces: new Map(), sessions: new Map() }), mask: (text: string) => text, homeDir: '/home'
        } as never).rows(1)[0]
        expect(rowOf(view({ ownerBot: 'event' }))).toMatchObject({ kind: 'cron', ownerBot: 'event' })
        expect(rowOf(view({}))).not.toHaveProperty('ownerBot')
        expect(rowOf(view({ mode: 'bot', bot: 'contest', ownerBot: 'event' }))).not.toHaveProperty('ownerBot')
        const sent = { ...rowOf(view({ ownerBot: 'event' })) }
        expect(readSharedItem(sent)).toMatchObject({ ownerBot: 'event' })
    })
})
