import { type ElectronApplication, expect, type Page, test } from '@playwright/test'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { type Pair, withTwoMacs } from './fixtures/two-macs'
import { chooseSidebarView, openMapAround, REPO_ROOT, writeToTerminal } from './helpers'

/**
 * T2132 as it was reported: the MacBook's Related tree showed a session of the Mini with a green check while three
 * subagents it had started still ran there. Two real apps. One session is open on the MacBook too, the other is held by the
 * Mini's app and only listed. `T2132_OLD_APP_ROOT=<a build from before>` plays each Mac on it; `T2132_SHOTS=<dir>` saves screens.
 */
const MOCK = path.join(REPO_ROOT, 'tests/terminal/fixtures/agents-wait-mock.cjs')
const OLD = process.env.T2132_OLD_APP_ROOT
const SHOTS = process.env.T2132_SHOTS
const OWNER = 'owner-t2132@example.com'

async function freePort(): Promise<number> {
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo
    await new Promise((resolve) => server.close(resolve))
    return port
}

async function openPhone(host: ElectronApplication, url: string): Promise<Page> {
    const created = host.waitForEvent('window')
    await host.evaluate(({ BrowserWindow, session }, o) => {
        session.fromPartition('persist:t2132').webRequest.onBeforeSendHeaders((details, callback) =>
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
        void new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: 'persist:t2132', backgroundThrottling: false } }).loadURL(o.url)
    }, { url, owner: OWNER })
    const phone = await created
    await phone.waitForLoadState('domcontentloaded')
    return phone
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    // a Home session's label is this computer's own name
    await page.evaluate((own) => {
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (walk.nextNode()) if (own.some((name) => walk.currentNode.nodeValue!.includes(name))) walk.currentNode.nodeValue = 'home'
    }, [os.hostname(), os.userInfo().username, 'climanager-two-macs', 'two-macs-mac'])
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

interface Scene extends Pair {
    /** Runs in the Mini's terminal daemon: open on the MacBook as well. */
    opened: string
    /** Runs in the Mini's app: a listed row on the MacBook. */
    listed: string
    phone: Page | null
}

async function scene(roots: { mini?: string; mac?: string; listMs?: string }, run: (it: Scene) => Promise<void>): Promise<void> {
    const port = await freePort()
    const status = test.info().outputPath('tailscale.json')
    fs.writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, HostName: 'macbook', DNSName: 'macbook.tail1234.ts.net.', OS: 'macOS', Online: true }, User: { '42': { LoginName: OWNER } } }))
    await withTwoMacs(roots.mini, async (pair) => {
        const claude = path.join(pair.miniHome, 'agents', 'claude')
        fs.mkdirSync(path.dirname(claude), { recursive: true })
        fs.writeFileSync(claude, `#!/bin/bash\nexec -a claude node ${MOCK} held\n`, { mode: 0o755 })
        const start = async (name: string): Promise<string> => {
            const made = await pair.miniCall('POST', '/v1/sessions', { workspaceId: 'ws-mini', name, command: claude })
            expect(made.status, JSON.stringify(made.json)).toBe(200)
            return made.json.session.id as string
        }
        const opened = await start('Site review')
        await expect.poll(async () => (await pair.macCall('GET', '/v1/sessions?scope=all')).json.map((s: { id: string }) => s.id), { timeout: 40_000 }).toContain(opened)
        expect((await pair.macCall('POST', `/v1/sessions/${pair.macSession}/relations`, { child: opened })).status).toBe(201)
        expect((await pair.miniCall('PATCH', '/v1/settings', { showSessionStatus: true, keepSessionsAcrossRestarts: false })).status).toBe(200)
        const phone = roots.mac ? null : await openPhone(pair.mac.app, `http://127.0.0.1:${port}/`)
        await chooseSidebarView(pair.mac.page, 'tree')
        const listed = await start('Release notes')
        await expect(pair.mac.page.locator(`[data-host-catalog-row="${listed}"]`)).toBeVisible({ timeout: 40_000 })
        await run({ ...pair, opened, listed, phone })
        expect(pair.mac.pageErrors).toEqual([])
        expect(pair.mini.pageErrors).toEqual([])
    }, {
        macSettings: { showSessionStatus: true, showHomeWorkspace: false, portMonitorEnabled: false, phone: { enabled: true, port } },
        macEnv: { CLIMANAGER_PHONE_TAILSCALE_STATUS: status, ...(roots.listMs ? { CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: roots.listMs } : {}) },
        ...(roots.mac ? { macAppRoot: roots.mac } : {})
    })
}

const views = (it: Scene) => {
    const { page } = it.mac
    return {
        sidebar: page.locator(`[data-session-item="${it.opened}"] [data-session-status]`),
        pill: page.locator(`[data-map-page] [data-map-node="${it.opened}"]`),
        row: page.locator(`[data-host-catalog-row="${it.listed}"] [data-host-catalog-state]`),
        listedPill: page.locator(`[data-map-page] [data-map-node="${it.listed}"]`)
    }
}
const aroundLead = async (it: Scene): Promise<void> => {
    await openMapAround(it.mac.page, it.macSession)
    await it.mac.page.locator('[data-map-page] [data-map-view-option="map"]').click()
}
/** The turn ends once the MacBook has seen it at work: the subagents go on. */
const waits = async (it: Scene, id: string): Promise<void> => {
    if (id === it.opened) await expect(views(it).sidebar).toHaveAttribute('data-session-status', 'working', { timeout: 20_000 })
    await writeToTerminal(it.mini.page, id, 'w')
    await expect.poll(async () => JSON.stringify((await it.miniCall('GET', `/v1/sessions/${id}/output?lines=20`)).json), { timeout: 30_000 }).toContain('Waiting for 2 background agents')
}

test('T2132 another Mac\'s session is drawn at work in the Related tree, the sidebar and on the phone until its subagents end', async () => {
    test.setTimeout(240_000)
    // nearly the ten seconds between two lists of a Mac
    await scene({ listMs: '9000' }, async (it) => {
        const { sidebar, pill, row } = views(it)
        await openMapAround(it.mac.page, it.macSession)
        await waits(it, it.opened)
        await waits(it, it.listed)
        // the turn ended just after a list came, so the row is read without the Mini's word first
        const inList = it.mac.page.locator(`[data-related-row="${it.opened}"] [data-related-state]`)
        await expect(inList).toHaveAttribute('data-related-state', 'idle', { timeout: 6_000 })
        await expect(inList).toHaveAttribute('data-related-state', 'busy', { timeout: 20_000 })
        for (let second = 0; second < 8; second++) {
            expect(await inList.getAttribute('data-related-state')).toBe('busy')
            await it.mac.page.waitForTimeout(1000)
        }
        await aroundLead(it)
        await expect(pill).toHaveAttribute('data-map-state', 'working')
        await expect(sidebar).toHaveAttribute('data-session-status', 'working')
        await expect(row).toHaveAttribute('data-host-catalog-state', 'working', { timeout: 20_000 })
        const list = it.phone!
        const phoneRow = list.locator(`[data-testid="phone-session-row"][data-session-id="${it.opened}"]`)
        const phoneOther = list.locator(`[data-testid="phone-other-row"][data-session-id="${it.listed}"]`)
        await expect(phoneRow).toHaveAttribute('data-state', 'working', { timeout: 20_000 })
        await list.getByTestId('phone-tab-tree').click()
        await expect(phoneOther).toHaveAttribute('data-state', 'working', { timeout: 20_000 })
        // the turn is over, and said to be, all this while
        for (let second = 0; second < 12; second++) {
            expect(await pill.getAttribute('data-map-state')).toBe('working')
            expect(await sidebar.getAttribute('data-session-status')).toBe('working')
            expect(await row.getAttribute('data-host-catalog-state')).toBe('working')
            await it.mac.page.waitForTimeout(1000)
        }
        const said = (await it.miniCall('GET', '/v1/sessions?scope=all')).json as Array<{ id: string; state: string }>
        expect(said.filter(({ id }) => id === it.opened || id === it.listed).map(({ state }) => state)).toEqual(['idle', 'idle'])
        await shot(it.mac.page, 'mac')
        await shot(list, 'phone')

        await writeToTerminal(it.mini.page, it.opened, 'f')
        await writeToTerminal(it.mini.page, it.listed, 'f')
        await expect(pill).toHaveAttribute('data-map-state', 'done', { timeout: 20_000 })
        await expect(sidebar).toHaveAttribute('data-session-status', 'done')
        await expect(row).toHaveCount(0, { timeout: 20_000 })
        await expect(phoneRow).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
        await expect(phoneOther).toHaveAttribute('data-state', 'idle', { timeout: 20_000 })
        await openMapAround(it.mac.page, it.macSession)
        await expect(inList).toHaveAttribute('data-related-state', 'idle', { timeout: 10_000 })
        await aroundLead(it)
        // no answer that was on its way brings it back
        for (let second = 0; second < 8; second++) {
            expect(await pill.getAttribute('data-map-state')).toBe('done')
            await it.mac.page.waitForTimeout(1000)
        }
    })
})

test('T2132 a Mac that went away keeps its rows as they were, dimmed, and they follow again when it answers', async () => {
    test.setTimeout(240_000)
    await scene({}, async (it) => {
        const { sidebar, row } = views(it)
        await waits(it, it.opened)
        await waits(it, it.listed)
        await expect(sidebar).toHaveAttribute('data-session-status', 'working', { timeout: 20_000 })
        await expect(row).toHaveAttribute('data-host-catalog-state', 'working', { timeout: 20_000 })
        const pid = it.mini.app.process().pid!
        process.kill(pid, 'SIGSTOP')
        process.kill(it.daemonPid, 'SIGSTOP')
        try {
            await expect(it.mac.page.locator(`[data-host-catalog-row="${it.listed}"]`)).toHaveAttribute('data-host-unreachable', 'true', { timeout: 60_000 })
            await expect(row).toHaveAttribute('data-host-catalog-state', 'working')
        } finally {
            process.kill(it.daemonPid, 'SIGCONT')
            process.kill(pid, 'SIGCONT')
        }
        await expect(it.mac.page.locator(`[data-host-catalog-row="${it.listed}"]`)).not.toHaveAttribute('data-host-unreachable', 'true', { timeout: 60_000 })
        await writeToTerminal(it.mini.page, it.opened, 'f')
        await writeToTerminal(it.mini.page, it.listed, 'f')
        await expect(row).toHaveCount(0, { timeout: 30_000 })
        await expect(sidebar).toHaveAttribute('data-session-status', 'done', { timeout: 30_000 })
    })
})

for (const [who, roots] of [['the Mini', { mini: OLD }], ['the MacBook', { mac: OLD }]] as const) {
    test(`T2132 with ${who} on an older app both work as they did`, async () => {
        test.skip(!OLD, 'T2132_OLD_APP_ROOT=<a build from before>')
        test.setTimeout(240_000)
        await scene(roots, async (it) => {
            const { sidebar, pill, row } = views(it)
            await aroundLead(it)
            await waits(it, it.opened)
            await waits(it, it.listed)
            await expect(pill).toHaveAttribute('data-map-state', 'done', { timeout: 20_000 })
            for (let second = 0; second < 15; second++) {
                expect(await pill.getAttribute('data-map-state')).toBe('done')
                await it.mac.page.waitForTimeout(1000)
            }
            await expect(sidebar).toHaveAttribute('data-session-status', 'done')
            await expect(row).toHaveCount(0)
        })
    })
}
