import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sandbox } from './fixtures/fake-ssh-host'
import { APP_ROOT, REPO_ROOT, chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { applyHostHidden, applyHostMetadata, type IncomingHostMetadata } from '../../src/main/HostSessions'
import { unlistedSessionIds } from '../../src/renderer/src/utils/relatedSessions'
import type { TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T892 — fb-1223 65c5e5ad: an Autocron run works in a session its own Mac keeps out of the lists; another Mac that shows
 * that Mac's sessions listed it all the same. It leaves it out too now, until its own Mac shows it. Two real apps as
 * T481: a run on the «Mini», the sidebar of the «MacBook». T892_SHOTS=<dir> (+ T892_LABEL) saves captures.
 */

const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`

test.describe('T892 unit', () => {
    const row = (hidden?: boolean): IncomingHostMetadata => ({ id: 's1', name: 'Run', role: null, tags: [], remote: null, aiControlled: false, controlledBy: '', connectedAt: '', ...(hidden === undefined ? {} : { hidden }) })
    const session = (): TerminalSession => ({ id: 's1', name: 'Run', cwd: '/', remote: { host: 'mini', via: 'daemon', hostOwned: true } }) as unknown as TerminalSession
    const unlisted = (s: TerminalSession): string[] => [...unlistedSessionIds([], [{ id: 'w', name: 'W', path: '/', sessions: [s] }] as unknown as Workspace[])]

    test('hidden there is hidden here, shown there is shown here; an older host says nothing', () => {
        const s = session()
        expect(applyHostHidden(s, row())).toBe(false)
        expect(unlisted(s)).toEqual([])
        expect(applyHostHidden(s, row(true))).toBe(true)
        expect(applyHostHidden(s, row(true)), 'no change, no write').toBe(false)
        expect(unlisted(s)).toEqual(['s1'])
        expect(s.hidden, 'not this Mac\'s own Autocron\'s: its sweep would show it').toBeUndefined()
        expect(applyHostHidden(s, row(false))).toBe(true)
        expect(unlisted(s)).toEqual([])
    })

    test('an edit read back does not say whether it is hidden, so it stays as it was', () => {
        const s = session()
        applyHostHidden(s, row(true))
        applyHostMetadata(s, { ...row(), name: 'Renamed' })
        expect(s.name).toBe('Renamed')
        expect(unlisted(s)).toEqual(['s1'])
    })
})

test('T892 the MacBook leaves out a session the Mini\'s Autocron runs in the background, and lists it once the Mini shows it', async () => {
    test.setTimeout(180_000)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electronBinary = require('electron') as unknown as string
    const apps: LaunchResult[] = []
    const temps: string[] = []
    let daemonPid = 0
    const temp = (prefix: string): string => {
        const made = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
        temps.push(made)
        return made
    }
    try {
        const box = sandbox({ tmux: false, apiForward: true })
        temps.push(box.root)
        const job = temp('climanager-t892-job-')
        const agent = path.join(box.home, 'claude')
        fs.writeFileSync(agent, `#!/bin/sh\nexec ${q(process.execPath)} ${q(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript ${q(path.join(job, 'run.jsonl'))}\n`, { mode: 0o755 })
        const miniApi = path.join(box.home, '.climanager')
        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: job, name: 'Mini work', sessions: [{ id: 'mini-own', name: 'Mini own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: box.home, CLIMANAGER_HOME: miniApi, CLIMANAGER_TEST_PTY_DAEMON: '1', CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { sessionsFromOtherMacs: { enabled: true } }
        })
        apps.push(mini)
        const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        daemonPid = Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0])
        const discovery = path.join(miniApi, 'control-api.json')
        await expect.poll(() => fs.existsSync(discovery), { timeout: 15_000 }).toBe(true)
        const api = JSON.parse(fs.readFileSync(discovery, 'utf8')) as { url: string; token: string }
        const call = async (route: string, body: unknown): Promise<any> => (await fetch(api.url + route, { method: 'POST', headers: { Authorization: `Bearer ${api.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't892' }, body: JSON.stringify(body) })).json()
        const made = await call('/v1/crons', { name: 'Skill sync', schedule: '0 8 * * 0', agent, cwd: job, prompt: 'sync the skills', runNow: true })
        expect(made.run, JSON.stringify(made)).toMatchObject({ status: 'started' })
        const id = made.run.sessionId as string

        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t892-mac-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: {
                HOME: temp('climanager-t892-home-'), CLIMANAGER_HOME: temp('climanager-t892-api-'), CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500',
                CLIMANAGER_TEST_REMOTE_BRIDGE: `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js'))} --user-data ${q(mini.userDataDir)}`
            },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        const { page } = mac
        await chooseSidebarView(page, 'list')
        const stored = (): any => (JSON.parse(fs.readFileSync(path.join(mac.userDataDir, 'config.json'), 'utf8')).workspaces as Array<{ sessions?: any[] }>).flatMap((w) => w.sessions ?? []).find((s) => s.id === id)
        await expect.poll(() => stored()?.remote?.hostOwned ?? false, { timeout: 30_000 }).toBe(true)
        const row = (session: string) => page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${session}"]`)
        await expect(row('mini-own'), 'the Mini\'s other session is listed').toBeVisible({ timeout: 15_000 })
        await page.waitForTimeout(4000)
        if (process.env.T892_SHOTS) {
            fs.mkdirSync(process.env.T892_SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(process.env.T892_SHOTS, `65c5e5ad-${process.env.T892_LABEL ?? 'run'}.png`) })
        }
        await expect(row(id), 'the run works out of the lists there, and here').toHaveCount(0)

        // the person opens it on the Mini: it is a listed session there, and here
        await mini.page.evaluate((sessionId) => window.api.openCronSession(sessionId), id)
        await expect(row(id)).toBeVisible({ timeout: 15_000 })
    } finally {
        for (const ctx of apps.reverse()) await closeApp(ctx).catch(() => undefined)
        if (daemonPid) try { process.kill(daemonPid, 'SIGKILL') } catch { /* gone */ }
        for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
})
