import { test, expect } from '@playwright/test'
import fs from 'fs'
import { sandbox } from './fixtures/fake-ssh-host'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, chooseSidebarView, type LaunchResult, APP_ROOT } from './helpers'

/**
 * T481 — the MacBook shows the Mini's own sessions (decision 0024, slice 3b, the person 2026-12-15). Two real apps on
 * this Mac, as T421: the «Mini» (its terminals in its daemon — «Keep Sessions Across Restarts» on — and «Sessions from
 * other Macs» on) and the «MacBook», whose host entry says «Open new sessions in CLI Manager». The MacBook reaches the
 * Mini's daemon through the built bridge run by `sh -c` (CLIMANAGER_TEST_REMOTE_BRIDGE).
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')

const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

type Api = <T = any>(method: string, route: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; json: T }>

async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body, headers) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't481', ...headers },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

const stored = (userDataDir: string): { sessions: any[]; folders: any[]; dismissed: unknown; relations: any[] } => {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
    return {
        sessions: (config.workspaces as Array<{ sessions: any[] }>).flatMap((w) => w.sessions ?? []),
        folders: config.sessionFolders ?? [],
        dismissed: config.hostSessions?.dismissed ?? null,
        relations: config.sessionRelations ?? []
    }
}

test.describe('T481 the MacBook shows the Mini\'s own sessions', () => {
    const apps: LaunchResult[] = []
    const temps: string[] = []
    const pids: number[] = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }

    test.afterEach(async () => {
        for (const ctx of apps.splice(0)) await closeApp(ctx).catch(() => undefined)
        for (const pid of pids.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    })

    test('a session the Mini opened shows on the MacBook under the same id; read, type, let go, ended on the Mini', async () => {
        test.setTimeout(300_000)
        const box = sandbox({ tmux: false, apiForward: true })
        temps.push(box.root)
        const miniHome = box.home
        const miniApi = path.join(box.home, '.climanager')
        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('climanager-t481-mini-ws-'), name: 'Mini work', sessions: [{ id: 'mini-seed', name: 'Mini seed' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: miniHome, CLIMANAGER_HOME: miniApi, CLIMANAGER_TEST_PTY_DAEMON: '1', CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { sessionsFromOtherMacs: { enabled: true } }
        })
        apps.push(mini)
        const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        pids.push(Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]))
        let miniCall = await controlApi(miniApi)
        const miniTail = async (id: string): Promise<string> => (await miniCall('GET', `/v1/sessions/${id}/output?mode=tail`)).json?.lines?.join('\n') ?? ''

        // ① the Mini's Control API opens a session (as a session running on the Mini does): it runs in the Mini's daemon
        const opened = await miniCall('POST', '/v1/sessions', { workspaceId: 'ws-mini', name: '감량 L1' })
        expect(opened.status, JSON.stringify(opened.json)).toBe(200)
        const id = opened.json.session.id as string
        expect((await miniCall('POST', `/v1/sessions/${id}/input`, { text: 'echo MINI-PID=$$', submit: true })).status).toBe(200)
        await expect.poll(() => miniTail(id), { timeout: 15_000 }).toMatch(/MINI-PID=\d+/)
        const shellPid = Number(/MINI-PID=(\d+)/.exec(await miniTail(id))![1])
        pids.push(shellPid)
        expect((await miniCall('POST', `/v1/sessions/${id}/input`, { text: 'echo SIZE-A=$(stty size | tr " " x)', submit: true })).status).toBe(200)
        await expect.poll(() => miniTail(id), { timeout: 10_000 }).toMatch(/SIZE-A=\d+x\d+/)
        const miniSize = /SIZE-A=(\d+x\d+)/.exec(await miniTail(id))![1]

        const macHome = temp('climanager-t481-mac-home-')
        const macApi = temp('climanager-t481-mac-api-')
        const bridge = `HOME=${q(miniHome)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t481-mac-ws-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: macHome, CLIMANAGER_HOME: macApi, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_TEST_REMOTE_BRIDGE: bridge, CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        // two windows of different sizes: the Mini's pty takes the MacBook's when it is looked at there (decision 0024)
        await resizeMainWindow(mac.app, 1500, 900)
        let macCall = await controlApi(macApi)
        const macTail = async (sid: string): Promise<string> => (await macCall('GET', `/v1/sessions/${sid}/output?mode=tail`)).json?.lines?.join('\n') ?? ''

        // ② the MacBook shows it: same id, the Mini's name, in the host's folder, without claiming local AI control
        await expect.poll(() => stored(mac.userDataDir).sessions.find((s) => s.id === id)?.remote?.hostOwned ?? null, { timeout: 20_000 }).toBe(true)
        const shown = stored(mac.userDataDir).sessions.find((s) => s.id === id)
        expect(shown.name).toBe('감량 L1')
        expect(shown.aiControl).toBeUndefined()
        expect(shown.remote).toMatchObject({ host: 'mini-host', hostId: 'h-mini', via: 'daemon', hostOwned: true })
        expect(stored(mac.userDataDir).folders.find((f: any) => f.id === shown.sessionFolderId)?.name).toBe('Mini')
        const route = `/v1/sessions/${id}`
        const row = mac.page.locator(`[data-session-item="${id}"]`).first()
        await chooseSidebarView(mac.page, 'list')
        const hostName = 'Updated on Mini'
        expect((await miniCall('POST', route + '/rename', { name: hostName })).status).toBe(200)
        expect((await miniCall('POST', route + '/labels', { role: 'work', tags: ['#batch'] })).status).toBe(200)
        await expect.poll(async () => (await macCall('GET', route)).json, { timeout: 8000 }).toMatchObject({
            name: hostName, role: 'work', tags: ['batch'], aiControlled: true, sessionFolder: { name: 'Mini' }
        })
        await expect(row).toContainText(hostName)
        await expect(row).toHaveAttribute('data-session-role', 'ai')
        await expect(row).toHaveAttribute('data-session-tags', 'batch')
        const filtered = await macCall('GET', '/v1/sessions?role=work&tag=batch')
        expect(filtered.json.map((s: { id: string }) => s.id)).toContain(id)
        const viewerName = 'Updated on MacBook'
        expect((await macCall('POST', route + '/rename', { name: viewerName })).status).toBe(200)
        expect((await miniCall('GET', route)).json.name).toBe(viewerName)
        expect((await macCall('POST', route + '/labels', { tags: ['#next', 'NEXT'] })).status).toBe(200)
        expect(stored(mini.userDataDir).sessions.find(s => s.id === id)).toMatchObject({ name: viewerName, role: 'work', tags: ['next'] })
        expect(stored(mac.userDataDir).sessions.find(s => s.id === id)).toMatchObject({ name: viewerName, role: 'work', tags: ['next'] })
        expect((await macCall('POST', route + '/rename', { name: 'No second hop' }, { 'X-Climanager-Forwarded': '1' })).status).toBe(403)

        const editName = async () => {
            await row.click({ button: 'right' })
            await mac.page.locator('[data-sidebar-menu="session"]').getByText('Rename', { exact: true }).click()
            return row.locator('input[type="text"]')
        }
        const untouched = await editName()
        await expect(untouched).toHaveValue(viewerName)
        const whileEditing = 'Changed while editing'
        expect((await miniCall('POST', route + '/rename', { name: whileEditing })).status).toBe(200)
        await expect.poll(async () => (await macCall('GET', route)).json.name).toBe(whileEditing)
        await untouched.press('Enter')
        await expect(row).toContainText(whileEditing)
        const fromSidebar = 'Edited in sidebar'
        const field = await editName()
        await expect(field).toHaveValue(whileEditing)
        await field.fill(fromSidebar)
        await field.press('Enter')
        await expect(row).toContainText(fromSidebar)
        expect((await miniCall('GET', route)).json.name).toBe(fromSidebar)
        expect(await mac.page.evaluate(id => window.api.setSessionLabels(id, { role: null, tags: [] }), id)).toEqual({ role: null, tags: [] })
        expect((await miniCall('GET', route)).json).toMatchObject({ role: null, tags: [] })
        expect((await miniCall('POST', route + '/release')).status).toBe(200)
        await expect(row).toHaveAttribute('data-session-role', 'user', { timeout: 8000 })
        expect(stored(mac.userDataDir).sessions.find(s => s.id === id).aiControl).toBeUndefined()

        // the memo is the Mini's (report c4dcf724): written there it shows here, written here it is there
        const memoOf = (ctx: LaunchResult): string[] => {
            const at = stored(ctx.userDataDir).sessions.find((s) => s.id === id)
            return [at?.memo ?? '', ...(at?.memoPages ?? [])]
        }
        const openMemo = async (page: LaunchResult['page']): Promise<void> => {
            await page.locator(`[data-session-item="${id}"]`).first().click()
            await page.locator(`[data-session-memo-toggle="${id}"]`).click()
        }
        const memoBox = (page: LaunchResult['page']) => page.locator(`[data-session-memo-panel="${id}"] textarea`)
        const note = mac.page.locator(`[data-session-memo-panel="${id}"] [data-memo-host-note]`)
        await openMemo(mini.page)
        await memoBox(mini.page).fill('written on the Mini')
        await openMemo(mac.page)
        await expect(memoBox(mac.page)).toHaveValue('written on the Mini', { timeout: 15_000 })
        await memoBox(mac.page).fill('written on the MacBook')
        await expect.poll(() => memoOf(mini), { timeout: 10_000 }).toEqual(['written on the MacBook'])
        await expect(memoBox(mini.page), 'the Mini\'s open memo follows').toHaveValue('written on the MacBook')
        await expect(note).toHaveCount(0)
        expect((await macCall('POST', `/v1/hosts/Mini/api${route}/memo`, { pages: ['an AI'], base: ['written on the MacBook'] })).status).toBe(403)
        expect((await miniCall('POST', `${route}/memo`, { pages: ['an AI'], base: ['written on the MacBook'] })).status).toBe(403)

        fs.writeFileSync(path.join(box.root, 'fail-hosts'), 'mini-host\n')
        // the Mini does not answer: the memo stays, an edit waits and says so; the Mini's own words meanwhile are kept too
        await memoBox(mac.page).fill('written while the Mini was away')
        await expect(note).toHaveText('Not on mini-host yet. It goes there when mini-host answers.', { timeout: 10_000 })
        if (process.env.T481_SHOTS) await mac.page.screenshot({ path: path.join(process.env.T481_SHOTS, 'memo-unsent.png') })
        await memoBox(mini.page).fill('the Mini wrote meanwhile')
        await expect.poll(() => memoOf(mini)).toEqual(['the Mini wrote meanwhile'])
        fs.rmSync(path.join(box.root, 'fail-hosts'))
        const both = ['the Mini wrote meanwhile', 'written while the Mini was away']
        await expect.poll(() => memoOf(mini), { timeout: 20_000 }).toEqual(both)
        await expect.poll(() => memoOf(mac)).toEqual(both)
        await expect(note).toHaveCount(0)
        await expect(memoBox(mac.page), 'its own page is still the one on screen').toHaveValue(both[1])
        await memoBox(mac.page).press('End')
        await memoBox(mac.page).pressSequentially(', and on')
        await expect.poll(() => memoOf(mini), { timeout: 10_000 }).toEqual([both[0], both[1] + ', and on'])
        // a new page here while the Mini adds one of its own: letters typed next are not put into the Mini's
        fs.writeFileSync(path.join(box.root, 'fail-hosts'), 'mini-host\n')
        await mac.page.locator(`[data-session-memo-panel="${id}"]`).getByTestId('session-memo-new-page').click()
        await mini.page.locator(`[data-session-memo-panel="${id}"]`).getByTestId('session-memo-new-page').click()
        await memoBox(mini.page).fill('a page from the Mini')
        await expect.poll(() => memoOf(mini).at(-1)).toBe('a page from the Mini')
        fs.rmSync(path.join(box.root, 'fail-hosts'))
        await expect.poll(() => memoOf(mac), { timeout: 20_000 }).toContain('a page from the Mini')
        await mac.page.waitForTimeout(800)
        await expect(memoBox(mac.page)).toHaveValue('')
        await memoBox(mac.page).pressSequentially('a page from the MacBook')
        await expect.poll(() => memoOf(mini), { timeout: 10_000 }).toEqual([both[0], both[1] + ', and on', 'a page from the Mini', 'a page from the MacBook'])
        await mac.page.locator(`[data-session-memo-toggle="${id}"]`).click()
        await mini.page.locator(`[data-session-memo-toggle="${id}"]`).click()
        fs.writeFileSync(path.join(box.root, 'fail-hosts'), 'mini-host\n')
        expect((await macCall('POST', route + '/rename', { name: 'Offline edit' })).status).toBeGreaterThanOrEqual(400)
        expect((await macCall('GET', route)).json.name).toBe(fromSidebar)

        const offlineName = await editName()
        await offlineName.fill('Offline rename')
        await offlineName.press('Enter')
        const unreachable = 'Could not reach Mini.'
        await expect.soft(mac.page.getByRole('alert').filter({ hasText: unreachable })).toBeVisible()
        await expect(row).toContainText(fromSidebar)
        await row.click({ button: 'right' })
        await mac.page.getByTestId('session-menu-edit-tags').click()
        const labels = mac.page.locator('[data-session-labels-dialog]')
        await labels.locator('[data-labels-role="work"]').click()
        await labels.locator('[data-labels-tag-input]').fill('offline')
        await labels.locator('[data-labels-save]').click()
        await expect(labels.getByRole('alert').filter({ hasText: unreachable })).toBeVisible()
        await mac.page.keyboard.press('Escape')
        await expect(labels).toHaveCount(0)
        for (const call of [macCall, miniCall]) {
            expect((await call('GET', route)).json).toMatchObject({ name: fromSidebar, role: null, tags: [] })
        }
        fs.unlinkSync(path.join(box.root, 'fail-hosts'))

        const setApi = async (app: LaunchResult, enabled: boolean) => {
            const state = await app.page.evaluate(enabled => window.api.setControlApi({ enabled, port: 0, aiFolderName: '' }), enabled)
            expect(state.running).toBe(enabled)
        }
        await setApi(mini, false)
        const apiOff = await editName()
        await apiOff.fill('Host API is off')
        await apiOff.press('Enter')
        await expect(mac.page.getByRole('alert').filter({ hasText: 'enable the Control API on Mini' })).toBeVisible()
        await expect(row).toContainText(fromSidebar)
        await setApi(mini, true)
        miniCall = await controlApi(miniApi)

        await setApi(mac, false)
        expect((await miniCall('POST', route + '/rename', { name: 'Viewer API off' })).status).toBe(200)
        await expect(row).toContainText('Viewer API off', { timeout: 8000 })
        const withoutApi = await editName()
        await withoutApi.fill('SSH from the viewer')
        await withoutApi.press('Enter')
        await expect(row).toContainText('SSH from the viewer')
        expect((await miniCall('GET', route)).json.name).toBe('SSH from the viewer')
        await setApi(mac, true)
        macCall = await controlApi(macApi)

        // ③ read and type: the Mini's shell gets the MacBook's line
        await expect.poll(() => macTail(id), { timeout: 15_000 }).toContain(`MINI-PID=${shellPid}`)
        expect((await macCall('POST', `/v1/sessions/${id}/input`, { text: 'echo FROM-MAC-$((40+2))', submit: true })).status).toBe(200)
        await expect.poll(() => miniTail(id), { timeout: 10_000 }).toContain('FROM-MAC-42')
        expect((await miniCall('POST', `/v1/sessions/${id}/input`, { text: 'echo FROM-MINI-$((6*7))', submit: true })).status).toBe(200)
        await expect.poll(() => macTail(id), { timeout: 10_000 }).toContain('FROM-MINI-42')
        // the MacBook shows it in its (wider) window: the Mini's app gave the pty that size
        expect((await macCall('POST', `/v1/sessions/${id}/focus`)).status).toBe(200)
        await sleep(1_500)
        expect((await macCall('POST', `/v1/sessions/${id}/input`, { text: 'echo SIZE-B=$(stty size | tr " " x)', submit: true })).status).toBe(200)
        await expect.poll(() => miniTail(id), { timeout: 10_000 }).toMatch(/SIZE-B=\d+x\d+/)
        const seen = await mac.page.evaluate((s) => { const t = (window as any).__termDebug.state(s); return `${t.rows}x${t.cols}` }, id)
        expect(seen).not.toBe(miniSize)
        expect(/SIZE-B=(\d+x\d+)/.exec(await miniTail(id))![1]).toBe(seen)

        // ④ the Mini opens another; the Mini ends it: the MacBook lets go of it too
        const second = await miniCall('POST', '/v1/sessions', { workspaceId: 'ws-mini', name: '감량 L2' })
        const secondId = second.json.session.id as string
        await expect.poll(() => stored(mac.userDataDir).sessions.some((s) => s.id === secondId), { timeout: 20_000 }).toBe(true)
        expect((await miniCall('DELETE', `/v1/sessions/${secondId}`)).status).toBe(200)
        await expect.poll(() => stored(mac.userDataDir).sessions.some((s) => s.id === secondId), { timeout: 20_000 }).toBe(false)

        // ⑤ the MacBook opens one on the Mini: the Mini shows it in «From other Macs» (3a), the MacBook shows it once
        const fromMac = await macCall('POST', '/v1/sessions', { workspaceId: 'ws-mac', host: 'Mini', name: 'from the MacBook' })
        expect(fromMac.status, JSON.stringify(fromMac.json)).toBe(200)
        const fromMacId = fromMac.json.session.id as string
        await expect.poll(() => stored(mini.userDataDir).sessions.find((s) => s.id === fromMacId)?.fromOtherMac?.from ?? null, { timeout: 20_000 }).not.toBeNull()
        await sleep(1_500)
        const macCopies = stored(mac.userDataDir).sessions.filter((s) => s.id === fromMacId)
        expect(macCopies).toHaveLength(1)
        expect(macCopies[0].remote?.hostOwned).toBeUndefined()

        // ⑤b that session — a lead the MacBook runs on the Mini — opens a worker through the Mini's API (2026-12-18
        // 「연 세션이 안보인다」): the MacBook shows the worker under the lead, not only in the host's folder
        const worker = await miniCall('POST', '/v1/sessions', { workspaceId: 'ws-mini', name: 'worker of the lead' }, { 'X-Caller-Session': fromMacId })
        expect(worker.status, JSON.stringify(worker.json)).toBe(200)
        const workerId = worker.json.session.id as string
        await expect.poll(() => stored(mini.userDataDir).relations.some((r) => r.from === fromMacId && r.to === workerId), { timeout: 10_000 }).toBe(true)
        await expect.poll(() => stored(mac.userDataDir).sessions.find((s) => s.id === workerId)?.remote?.hostOwned ?? null, { timeout: 20_000 }).toBe(true)
        await expect.poll(() => stored(mac.userDataDir).relations.filter((r) => r.from === fromMacId && r.to === workerId && r.kind === 'opened' && !r.dismissed).length, { timeout: 10_000 }).toBe(1)
        await chooseSidebarView(mac.page, 'tree')
        const workerRow = mac.page.locator(`[data-testid="session-tree-rows"] [data-session-item="${workerId}"]`)
        await expect(workerRow).toHaveAttribute('data-tree-depth', '1', { timeout: 10_000 })
        await sleep(1_500)
        expect(stored(mac.userDataDir).relations.filter((r) => r.to === workerId)).toHaveLength(1)
        await chooseSidebarView(mac.page, 'folders')

        // ⑥ closing it on the MacBook only lets go: the Mini's shell runs on and it is not shown again
        expect((await macCall('DELETE', `/v1/sessions/${id}`)).status).toBe(200)
        await sleep(2_500)
        expect(stored(mac.userDataDir).sessions.some((s) => s.id === id)).toBe(false)
        expect((stored(mac.userDataDir).dismissed as Record<string, string[]>)?.['mini-host']).toEqual(expect.arrayContaining([id]))
        expect(alive(shellPid)).toBe(true)
        expect((await miniCall('POST', `/v1/sessions/${id}/input`, { text: 'echo STILL-ON-MINI', submit: true })).status).toBe(200)
        await expect.poll(() => miniTail(id), { timeout: 10_000 }).toContain('STILL-ON-MINI')

        // ⑦ the MacBook quits: the Mini's sessions run on
        await closeApp(mac)
        apps.splice(apps.indexOf(mac), 1)
        await sleep(800)
        expect(alive(shellPid)).toBe(true)
    })

    test('a host whose daemon has no host-sessions feature: nothing is shown, quietly', async () => {
        test.setTimeout(120_000)
        // a bridge that answers like an older daemon's: a hello without the feature, then lists nothing of the host's
        const fake = temp('climanager-t481-old-')
        const script = path.join(fake, 'old-bridge.cjs')
        fs.writeFileSync(
            script,
            `const rl = require('readline').createInterface({ input: process.stdin })
let first = true
rl.on('line', (line) => {
    const m = JSON.parse(line)
    if (first) { first = false; process.stdout.write(JSON.stringify({ t: 'hello', ok: true, protocol: m.protocol, features: ['meta', 'foreign'] }) + '\\n'); return }
    if (m.t === 'list') process.stdout.write(JSON.stringify({ t: 'reply', rid: m.rid, ok: true, terminals: [{ id: 'old-own', gen: 'g', pid: 1, cols: 80, rows: 24, exited: null, hostOwn: true }] }) + '\\n')
})
`
        )
        const macApi = temp('climanager-t481-mac-api-')
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t481-mac-ws-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: {
                HOME: temp('climanager-t481-mac-home-'),
                CLIMANAGER_HOME: macApi,
                CLIMANAGER_TEST_REMOTE_BRIDGE: `ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(script)}`,
                CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500'
            },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        await controlApi(macApi)
        await sleep(4_000)
        const sessions = stored(mac.userDataDir).sessions
        expect(sessions.some((s) => s.id === 'old-own')).toBe(false)
        expect(sessions.filter((s) => s.remote)).toEqual([])
    })
})
