import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult } from './helpers'

/**
 * T331 — the Control API adds, edits and deletes Settings › Remote hosts entries in the app (decision 0021,
 * amended 2026-12-05): an open Settings › Remote hosts follows without reopening, the API's entries carry an
 * «Added by API» badge, the person's entry is edited and deleted over HTTP too (amended 2026-12-11) and keeps its mark, and a target that
 * is an ssh option never reaches config.json. Seeds the person's entry in config.json.
 */

const SHOTS = process.env.T331_SHOTS
const LABEL = process.env.T331_LABEL ?? 'after'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

const storedHosts = (userDataDir: string): Array<Record<string, unknown>> =>
    (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).remoteHosts ?? []) as Array<Record<string, unknown>>

async function controlApi(home: string): Promise<(method: string, route: string, body?: string | object) => Promise<{ status: number; json: any }>> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't331' },
            body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

test.describe('T331 remote hosts API in the app', () => {
    let ctx: LaunchResult | undefined
    const temps: string[] = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('add · edit · delete over REST; Settings follows; the person’s entry too', async () => {
        test.setTimeout(120_000)
        const apiHome = temp('climanager-t331-api-')
        const macHome = temp('climanager-t331-home-')
        const folder = temp('climanager-t331-ws-')
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t331', name: 'T331 project', path: folder, sessions: [{ id: 's-t331', name: 'T331 local' }] }],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                config: { remoteHosts: [{ id: 'person-host', name: 'Laptop box', target: 'laptop-box', enabled: true, createdAt: 1 }] },
                env: { HOME: macHome, CLIMANAGER_HOME: apiHome }
            }
        )
        const { page, userDataDir } = ctx
        await page.setViewportSize({ width: 1280, height: 860 })
        const api = await controlApi(apiHome)

        // Settings › Remote hosts stays open while the API works — it must follow without reopening.
        await page.locator('button[title^="Settings"]').first().click()
        await page.locator('.w-\\[800px\\]').getByTestId('settings-category-remote-hosts').click()
        const row = (id: string) => page.locator(`[data-remote-host="${id}"]`)
        await expect(row('person-host')).toBeVisible()
        await expect(row('person-host').getByTestId('remote-host-added-by-api')).toHaveCount(0)
        await shot(page, 'settings-before')

        const listed = await api('GET', '/v1/hosts')
        expect(listed.status).toBe(200)
        expect(listed.json.hosts).toEqual([expect.objectContaining({ id: 'person-host', addedBy: 'user' })])

        // add
        const added = await api('POST', '/v1/hosts', { name: 'Build box', target: 'bob@build-box:2222', claudeAccount: { mode: 'aswap' } })
        expect(added.status).toBe(201)
        expect(added.json.host).toMatchObject({ name: 'Build box', destination: 'ssh://bob@build-box:2222', claudeAccount: { mode: 'aswap' }, addedBy: 'api' })
        const id = added.json.host.id as string
        await expect(row(id)).toBeVisible()
        await expect(row(id).getByTestId('remote-host-row-name')).toHaveText('Build box')
        await expect(row(id).getByTestId('remote-host-added-by-api')).toHaveText('Added by API')
        expect(storedHosts(userDataDir).find((h) => h.id === id)).toMatchObject({ addedBy: 'api', target: 'bob@build-box:2222' })
        await shot(page, 'settings-added')

        // refusals write nothing
        const optionTarget = await api('POST', '/v1/hosts', { name: 'Evil', target: '-oProxyCommand=touch /tmp/t331' })
        expect(optionTarget.status).toBe(400)
        expect(optionTarget.json.error.code).toBe('bad_target')
        expect((await api('POST', '/v1/hosts', { name: 'build BOX', target: 'other' })).json.error.code).toBe('name_taken')
        expect((await api('POST', '/v1/hosts', '{not json')).status).toBe(400)
        expect(storedHosts(userDataDir).map((h) => h.name)).toEqual(['Laptop box', 'Build box'])
        // the person's entry: the API edits it too (amended 2026-12-11) — the mark still says who added it
        const theirsEdit = await api('POST', '/v1/hosts/Laptop%20box', { enabled: false })
        expect(theirsEdit.status).toBe(200)
        expect(theirsEdit.json.host).toMatchObject({ id: 'person-host', enabled: false, addedBy: 'user' })
        await expect(row('person-host')).toHaveAttribute('data-enabled', 'false')
        expect((await api('POST', '/v1/hosts/person-host', { enabled: true })).status).toBe(200)
        await expect(row('person-host')).toHaveAttribute('data-enabled', 'true')

        // edit: off, renamed — the row follows
        const edited = await api('POST', `/v1/hosts/${id}`, { name: 'GPU box', enabled: false })
        expect(edited.status).toBe(200)
        expect(edited.json.host).toMatchObject({ name: 'GPU box', enabled: false, target: 'bob@build-box:2222', addedBy: 'api' })
        await expect(row(id)).toHaveAttribute('data-enabled', 'false')
        await expect(row(id).getByTestId('remote-host-row-name')).toHaveText('GPU box')
        // an entry that is off refuses new sessions
        const refused = await api('POST', '/v1/sessions', { path: folder, host: 'GPU box', command: 'true' })
        expect(refused.status).toBe(409)
        expect(refused.json.error.code).toBe('host_disabled')

        // delete: gone from Settings and config.json; the person's entry stays
        const removed = await api('DELETE', '/v1/hosts/GPU%20box')
        expect(removed.status).toBe(200)
        expect(removed.json.removed).toBe(true)
        await expect(row(id)).toHaveCount(0)
        expect(storedHosts(userDataDir).map((h) => h.id)).toEqual(['person-host'])
        expect((await api('DELETE', `/v1/hosts/${id}`)).status).toBe(404)
        // and deletes the person's entry
        expect((await api('DELETE', '/v1/hosts/person-host')).json).toMatchObject({ removed: true, host: { addedBy: 'user' } })
        await expect(row('person-host')).toHaveCount(0)
        expect(storedHosts(userDataDir)).toEqual([])
        await shot(page, 'settings-after')
        expect(fs.existsSync('/tmp/t331')).toBe(false)
    })

    test('CLI Manager hosts and «Sessions from other Macs» over REST; the open Settings page follows (decision 0024)', async () => {
        test.setTimeout(120_000)
        const apiHome = temp('climanager-t331-api-')
        const macHome = temp('climanager-t331-home-')
        ctx = await launchAppWithWorkspaces([{ id: 'ws-t331b', name: 'T331 other Macs', sessions: [{ id: 's-t331b', name: 'T331 local' }] }], {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { HOME: macHome, CLIMANAGER_HOME: apiHome }
        })
        const { page, userDataDir } = ctx
        const pidFile = path.join(userDataDir, 'pty-daemon', 'daemon.pid')
        try {
            await page.setViewportSize({ width: 1280, height: 860 })
            const api = await controlApi(apiHome)
            await page.locator('button[title^="Settings"]').first().click()
            await page.locator('.w-\\[800px\\]').getByTestId('settings-category-remote-hosts').click()
            const toggle = page.getByTestId('sessions-from-other-macs-switch')
            await expect(toggle).toHaveAttribute('aria-checked', 'false')

            const added = await api('POST', '/v1/hosts', { name: 'Mini', target: 'mini', runsCliManager: true })
            expect(added.status).toBe(201)
            expect(added.json.host).toMatchObject({ name: 'Mini', runsCliManager: true })
            await expect(page.getByTestId('remote-host-row-runs-cli-manager')).toHaveText('Sessions run in CLI Manager there')
            expect((await api('POST', '/v1/hosts', { name: 'Other', target: 'other', runsCliManager: 'yes' })).status).toBe(400)

            expect(await api('GET', '/v1/sessions-from-other-macs')).toEqual({ status: 200, json: { enabled: false } })
            expect((await api('POST', '/v1/sessions-from-other-macs', { enabled: 'on' })).status).toBe(400)
            expect(await api('POST', '/v1/sessions-from-other-macs', { enabled: true })).toEqual({ status: 200, json: { enabled: true } })
            // the page that was already open follows without being opened again
            await expect(toggle).toHaveAttribute('aria-checked', 'true')
            const config = (): any => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
            await expect.poll(() => config().sessionsFromOtherMacs?.enabled).toBe(true)
            // on, this Mac's daemon runs for the other Macs
            await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
            await shot(page, 'api-other-macs-on')
            expect(await api('POST', '/v1/sessions-from-other-macs', { enabled: false })).toEqual({ status: 200, json: { enabled: false } })
            await expect(toggle).toHaveAttribute('aria-checked', 'false')
            await expect.poll(() => config().sessionsFromOtherMacs?.enabled).toBe(false)
        } finally {
            const pid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]) : 0
            if (ctx) await closeApp(ctx)
            ctx = undefined
            if (pid) {
                try {
                    process.kill(pid, 'SIGKILL')
                } catch { /* gone */ }
            }
        }
    })
})
