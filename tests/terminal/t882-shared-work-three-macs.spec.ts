import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sandbox } from './fixtures/fake-ssh-host'
import { launchAppWithWorkspaces, closeApp, type LaunchResult } from './helpers'

/**
 * T882 — decision 0034 slice 1 in three real apps: A lists only B, B lists only C. C's Autocron job and checklist reach
 * A's store through B; a check on C sends on; a removed job leaves; and a copy is never a job — neither A nor B lists or
 * runs it. Nothing shows in a window yet, so A's store file is read.
 */

type Api = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>

async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(url + route, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't882' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

test('T882 a job and a checklist of C on A, through B', async () => {
    test.setTimeout(240_000)
    const apps: LaunchResult[] = []
    const temps: string[] = []
    const temp = (name: string): string => {
        temps.push(fs.mkdtempSync(path.join(os.tmpdir(), `climanager-t882-${name}-`)))
        return temps.at(-1)!
    }
    try {
        const toB = sandbox({ tmux: false, apiForward: true })
        const toC = sandbox({ tmux: false, apiForward: true })
        temps.push(toB.root, toC.root)
        const launch = async (name: string, home: string, apiHome: string, lists?: { host: string; ssh: string }): Promise<LaunchResult> => {
            const ctx = await launchAppWithWorkspaces([{ id: `ws-${name}`, path: temp(`${name}-ws`), name: `${name} work`, sessions: [] }], {
                settings: { controlApi: { enabled: true, port: 0 } },
                env: {
                    HOME: home, CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_MAC_NAME: `Mac ${name}`, CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500',
                    ...(lists ? { CLIMANAGER_TEST_SSH: lists.ssh } : {})
                },
                ...(lists ? { config: { remoteHosts: [{ id: `h-${lists.host}`, name: lists.host, target: `${lists.host}-host`, enabled: true, runsCliManager: true, createdAt: 1 }] } } : {})
            })
            apps.push(ctx)
            return ctx
        }
        const cHome = path.join(toC.home, '.climanager')
        const bHome = path.join(toB.home, '.climanager')
        const aHome = temp('a-api')
        await launch('c', toC.home, cHome)
        await launch('b', toB.home, bHome, { host: 'c', ssh: path.join(toC.bin, 'ssh') })
        const a = await launch('a', temp('a-home'), aHome, { host: 'b', ssh: path.join(toB.bin, 'ssh') })
        const [callC, callB, callA] = await Promise.all([controlApi(cHome), controlApi(bHome), controlApi(aHome)])

        const made = await callC('POST', '/v1/crons', { name: 'Yearly', schedule: '0 0 1 1 *', agent: 'claude', cwd: toC.home, prompt: 'count the year' })
        expect(made.status, JSON.stringify(made.json)).toBe(201)
        const list = await callC('POST', '/v1/checklists', { title: 'Plan of C', items: ['first', 'second'] })
        expect(list.status, JSON.stringify(list.json)).toBe(201)
        const jobId = made.json.cron.id as string
        const { id: listId, items } = list.json.checklist as { id: string; items: Array<{ id: string }> }

        const file = path.join(a.userDataDir, 'host-catalog', 'shared-items.json')
        const onA = (id: string): any => (fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')).items as any[]).find((item) => item.id === id) : undefined)
        await expect.poll(() => onA(jobId)?.name, { timeout: 60_000 }).toBe('Yearly')
        expect(onA(jobId)).toMatchObject({ kind: 'cron', enabled: true, folder: path.basename(toC.home), prompt: 'count the year', lastRun: null })
        await expect.poll(() => onA(items[1].id)?.status, { timeout: 30_000 }).toBe('planned')
        expect(onA(listId)).toMatchObject({ kind: 'checklist', title: 'Plan of C' })
        expect(fs.statSync(file).mode & 0o777).toBe(0o600)

        // the owner's own id, a Mac A does not list
        const store = JSON.parse(fs.readFileSync(path.join(a.userDataDir, 'host-catalog', 'store.json'), 'utf8')).store
        expect(store.macs.find((mac: any) => mac.id === onA(jobId).owner)).toMatchObject({ name: 'Mac c' })
        expect(fs.readFileSync(toB.log, 'utf8')).not.toContain('c-host')

        // a copy is no job and no checklist of A or B
        for (const call of [callA, callB]) {
            expect((await call('GET', '/v1/crons')).json).toEqual({ crons: [], runs: [] })
            expect(JSON.stringify((await call('GET', '/v1/checklists?status=all')).json)).not.toContain('Plan of C')
        }

        expect((await callC('POST', `/v1/checklists/${listId}/items/2`, { done: true })).status).toBe(200)
        await expect.poll(() => onA(items[1].id)?.status, { timeout: 30_000 }).toBe('done')
        expect((await callC('DELETE', `/v1/crons/${jobId}`)).status).toBe(200)
        await expect.poll(() => onA(jobId)?.deleted, { timeout: 30_000 }).toBe(true)
    } finally {
        for (const ctx of apps) await closeApp(ctx).catch(() => undefined)
        for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
})
