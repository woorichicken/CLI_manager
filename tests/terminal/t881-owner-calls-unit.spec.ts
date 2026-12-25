import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { CronStore } from '../../src/main/CronStore'
import { OwnerCalls, type OwnerCallsDeps } from '../../src/main/OwnerCalls'
import { RemoteApiError, RemoteControlApi } from '../../src/main/RemoteControlApi'
import { checklistItemRev, checklistRev, cronRev } from '../../src/main/sharedWorkRows'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { owner, type Owner } from './fixtures/owner-mac'

/**
 * T881 — decision 0034: an edit of another Mac's job or checklist is asked of the Mac that owns it, once. The owner is a
 * real ControlApiServer over real stores, reached through RemoteControlApi and the fake ssh (no Electron).
 */

const HOST = { target: 'mini', hostId: 'h-mini', name: 'Mini' }

test.describe('T881 an edit is asked of the owner, once', () => {
    let box: Sandbox
    let mini: Owner
    let calls: number
    let readAgain: string[]
    let api: RemoteControlApi

    test.beforeEach(async () => {
        box = sandbox({ tmux: false, apiForward: true })
        mini = await owner(box)
        calls = 0
        readAgain = []
        api = new RemoteControlApi({ sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'control'), thisMac: 'Book', timeoutMs: 8_000 })
    })
    test.afterEach(async () => {
        await mini.stop()
        fs.rmSync(box.root, { recursive: true, force: true })
    })

    const owners = (more: Partial<OwnerCallsDeps> = {}): OwnerCalls => new OwnerCalls({
        hostOf: () => ({ host: HOST, reachable: true, older: false }),
        nameOf: () => 'Mini',
        apiOn: () => true,
        call: async (host, request) => {
            calls += 1
            return api.forward(host.target, host.name, { ...request, contentType: 'application/json', client: 'shared' })
        },
        readAgain: async (hostId) => readAgain.push(hostId),
        ...more
    })
    const job = (): ReturnType<CronStore['list']>[number] => {
        const made = mini.crons.create({ name: 'Morning', schedule: '0 8 * * *', agent: 'claude', cwd: box.home, prompt: 'go' }, 'app')
        if (!made.ok) throw new Error(made.message)
        return made.job
    }

    test('taken: the owner\'s store changes, its rows are read again', async () => {
        const cron = job()
        const result = await owners().ask('mac-mini', { method: 'POST', path: `/v1/crons/${cron.id}/pause`, rev: cronRev(cron) })
        expect(result).toMatchObject({ ok: true, body: { cron: { id: cron.id, enabled: false } } })
        expect(mini.crons.get(cron.id)!.enabled).toBe(false)
        expect(readAgain).toEqual(['h-mini'])
        expect(calls).toBe(1)

        const { checklist } = mini.checklists.create({ title: 'Plan', items: ['one', 'two'], client: 'app' })!
        const item = checklist.items[1]
        expect(await owners().ask('mac-mini', { method: 'POST', path: `/v1/checklists/${checklist.id}/items/${item.id}`, body: { done: true }, rev: checklistItemRev(item) })).toMatchObject({ ok: true })
        expect(mini.checklists.get(checklist.id)!.items.map((i) => !!i.doneAt)).toEqual([false, true])
    })

    test('changed there meanwhile: nothing is overwritten, on every route that edits', async () => {
        const cron = job()
        const seen = cronRev(cron)
        mini.crons.update(cron.id, { prompt: 'edited on the Mini' })
        const now = JSON.stringify(mini.crons.get(cron.id))
        for (const [method, action] of [['POST', '/pause'], ['POST', '/resume'], ['POST', '/run'], ['POST', ''], ['DELETE', '']] as const) {
            const result = await owners().ask('mac-mini', { method, path: `/v1/crons/${cron.id}${action}`, rev: seen, ...(action === '' && method === 'POST' ? { body: { name: 'Mine' } } : {}) })
            expect(result, `${method} ${action}`).toMatchObject({ ok: false, why: 'changed' })
        }
        expect(JSON.stringify(mini.crons.get(cron.id))).toBe(now)
        expect(mini.runs).toEqual([])

        const { checklist } = mini.checklists.create({ title: 'Plan', items: ['one'], client: 'app' })!
        const [item] = checklist.items
        mini.checklists.updateItem(checklist.id, item.id, { text: 'one, reworded' })
        mini.checklists.update(checklist.id, { due: '2026-12-31' })
        const itemPath = `/v1/checklists/${checklist.id}/items/${item.id}`
        const list = JSON.stringify(mini.checklists.get(checklist.id))
        for (const request of [
            { method: 'POST', path: itemPath, body: { done: true }, rev: checklistItemRev(item) },
            { method: 'POST', path: `${itemPath}/answer`, body: { text: 'yes' }, rev: checklistItemRev(item) },
            { method: 'DELETE', path: itemPath, rev: checklistItemRev(item) },
            { method: 'POST', path: `/v1/checklists/${checklist.id}`, body: { title: 'Mine' }, rev: checklistRev(checklist) },
            { method: 'DELETE', path: `/v1/checklists/${checklist.id}`, rev: checklistRev(checklist) }
        ] as const) {
            expect(await owners().ask('mac-mini', request), `${request.method} ${request.path}`).toMatchObject({ ok: false, why: 'changed' })
        }
        expect(JSON.stringify(mini.checklists.get(checklist.id))).toBe(list)
        expect(readAgain).toHaveLength(calls)
    })

    test('a job that ran meanwhile is not «changed»; a call without rev works as before', async () => {
        const cron = job()
        mini.crons.addRun({ cronId: cron.id, plannedAt: 1, at: 2, trigger: 'scheduled', status: 'started', missedCount: 0 })
        expect(await owners().ask('mac-mini', { method: 'POST', path: `/v1/crons/${cron.id}/run`, rev: cronRev(cron) })).toMatchObject({ ok: true })
        expect(mini.runs).toHaveLength(1)
        mini.crons.update(cron.id, { prompt: 'other' })
        expect(await owners().ask('mac-mini', { method: 'POST', path: `/v1/crons/${cron.id}/pause` })).toMatchObject({ ok: true })
    })

    test('refused in the owner\'s own words; a removed one too', async () => {
        const cron = job()
        expect(await owners().ask('mac-mini', { method: 'POST', path: `/v1/crons/${cron.id}`, body: { schedule: 'never' }, rev: cronRev(cron) })).toMatchObject({ ok: false, why: 'refused', message: expect.stringMatching(/^Mini: schedule/) })
        mini.crons.remove(cron.id)
        expect(await owners().ask('mac-mini', { method: 'POST', path: `/v1/crons/${cron.id}/pause`, rev: cronRev(cron) })).toMatchObject({ ok: false, why: 'refused', code: 'cron_not_found' })
        expect(readAgain).toHaveLength(2)
    })

    test('off, not listed here, or this Mac\'s API off: not sent, and says nothing was changed', async () => {
        for (const more of [{ hostOf: () => ({ host: HOST, reachable: false, older: false }) }, { hostOf: () => ({ host: HOST, reachable: true, older: true }) }, { hostOf: () => null }, { apiOn: () => false }]) {
            expect(await owners(more).ask('mac-mini', { method: 'POST', path: '/v1/crons/x/pause' })).toMatchObject({ ok: false, why: 'unreachable', message: expect.stringMatching(/nothing was changed/i) })
        }
        expect(calls).toBe(0)
        await mini.stop()
        expect(await owners().ask('mac-mini', { method: 'POST', path: '/v1/crons/x/pause' })).toMatchObject({ ok: false, why: 'unreachable' })
        expect(readAgain).toEqual([])
    })

    test('the answer is lost after the owner did it: «may or may not», one call, the row read again', async () => {
        const cron = job()
        const lost = owners({
            call: async (host, request) => {
                calls += 1
                await api.forward(host.target, host.name, { ...request, client: 'shared' })
                throw new RemoteApiError(504, 'remote_timeout', 'No answer from Mini in time.', undefined, true)
            }
        })
        const result = await lost.ask('mac-mini', { method: 'POST', path: `/v1/crons/${cron.id}/run`, rev: cronRev(cron) })
        expect(result).toMatchObject({ ok: false, why: 'unknown', message: expect.stringContaining('may or may not') })
        expect(mini.runs).toHaveLength(1)
        expect(calls).toBe(1)
        expect(readAgain).toEqual(['h-mini'])
        // a server that broke while doing it is no refusal either
        const broke = owners({ call: async () => ({ status: 500, body: Buffer.from('{"error":{"code":"internal","message":"x"}}') }) })
        expect(await broke.ask('mac-mini', { method: 'POST', path: '/v1/crons/x/run' })).toMatchObject({ why: 'unknown' })
    })

    test('ssh: words from before a connection mean not sent; a cut, or silence, may have come after', async () => {
        const words = path.join(box.root, 'ssh-ends-with')
        const ssh = path.join(box.bin, 'ssh-ending')
        // once the file is there, a passed-on call ends as it says; `hang` never ends
        fs.writeFileSync(ssh, [
            '#!/bin/sh',
            `if [ -f '${words}' ]; then case "$*" in *"-W "*) grep -qx hang '${words}' && sleep 30; cat '${words}' >&2; sleep 0.1; grep -q '^climanager: ' '${words}' && exit 77; exit 255 ;; esac; fi`,
            `exec '${path.join(box.bin, 'ssh')}' "$@"`,
            ''
        ].join('\n'))
        fs.chmodSync(ssh, 0o755)
        const options = { sshBinary: ssh, controlDir: path.join(box.root, 'control'), thisMac: 'Book', timeoutMs: 20_000 }
        const cut = new RemoteControlApi(options)
        const call = (): Promise<{ status: number }> => cut.forward('mini', 'Mini', { method: 'POST', path: '/v1/crons', client: 't' })
        // the first call keeps the token (and gets a new script's slow first start on macOS out of the way)
        expect((await call()).status).toBe(400)
        const reached: Record<string, boolean> = {}
        for (const said of [
            'ssh: connect to host mini port 22: Operation timed out',
            'ssh: Could not resolve hostname mini: nodename nor servname provided, or not known',
            'someone@mini: Permission denied (publickey).',
            'Load key "/x/id_old": Permission denied\nsomeone@mini: Permission denied (publickey).',
            // the host took the connection but not the greeting (ssh 10.5)
            'Connection timed out during banner exchange\nConnection to 192.0.2.1 port 22 timed out',
            'kex_exchange_identification: read: Connection reset by peer\nConnection reset by 192.0.2.1 port 22',
            // the host's gate, which ends with 77
            'climanager: this Mac is not in the group',
            'Connection to mini closed by remote host.',
            // one that was up can end with the same last line
            'Connection reset by 192.0.2.1 port 22',
            // said on the way in, before another key was taken
            'Load key "/x/id_old": Permission denied',
            'Load key "/x/id_old": Permission denied\nConnection to mini closed by remote host.',
            'hang'
        ]) {
            fs.writeFileSync(words, `${said}\n`)
            if (said === 'hang') options.timeoutMs = 700
            const error = await call().then(() => null, (e: RemoteApiError) => e)
            reached[said] = error!.mayHaveReached
        }
        expect(Object.values(reached)).toEqual([false, false, false, false, false, false, false, true, true, true, true, true])
    })
})
