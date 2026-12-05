import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult } from './helpers'

/**
 * T329 — the Control API adds, edits and deletes Settings › Remote hosts entries in the app (decision 0021,
 * amended 2026-12-05): an open Settings › Remote hosts follows without reopening, the API's entries carry an
 * «Added by API» badge, the person's entry answers 403 added_by_user over HTTP and stays, and a target that
 * is an ssh option never reaches config.json. Seeds the person's entry in config.json.
 */

const SHOTS = process.env.T329_SHOTS
const LABEL = process.env.T329_LABEL ?? 'after'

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
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't329' },
            body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

test.describe('T329 remote hosts API in the app', () => {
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

    test('add · edit · delete over REST; Settings follows; the person’s entry is theirs', async () => {
        test.setTimeout(120_000)
        const apiHome = temp('climanager-t329-api-')
        const macHome = temp('climanager-t329-home-')
        const folder = temp('climanager-t329-ws-')
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t329', name: 'T329 project', path: folder, sessions: [{ id: 's-t329', name: 'T329 local' }] }],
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
        const optionTarget = await api('POST', '/v1/hosts', { name: 'Evil', target: '-oProxyCommand=touch /tmp/t329' })
        expect(optionTarget.status).toBe(400)
        expect(optionTarget.json.error.code).toBe('bad_target')
        expect((await api('POST', '/v1/hosts', { name: 'build BOX', target: 'other' })).json.error.code).toBe('name_taken')
        expect((await api('POST', '/v1/hosts', '{not json')).status).toBe(400)
        const theirsEdit = await api('POST', '/v1/hosts/Laptop%20box', { enabled: false })
        expect(theirsEdit.status).toBe(403)
        expect(theirsEdit.json.error.code).toBe('added_by_user')
        const theirsDelete = await api('DELETE', '/v1/hosts/person-host')
        expect(theirsDelete.status).toBe(403)
        expect(theirsDelete.json.error.code).toBe('added_by_user')
        expect(storedHosts(userDataDir).map((h) => h.name)).toEqual(['Laptop box', 'Build box'])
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
        await shot(page, 'settings-after')
        expect(fs.existsSync('/tmp/t329')).toBe(false)
    })
})
