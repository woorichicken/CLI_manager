import { test, expect } from '@playwright/test'
import { spawnSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { HOST_SESSIONS_FOLDER_NAME, HOST_SESSION_LABEL_VERSION } from '../../src/shared/hostSessions'
import { closeApp, launchAppWithWorkspaces, writeToTerminal, type LaunchResult } from './helpers'

/**
 * T421 — sessions other Macs started here (decision 0024), in the app. A real tmux on a private socket folder
 * (TMUX_TMPDIR) plays this Mac's `climanager` server with two sessions another Mac's launcher left: one with a label,
 * one without. With the switch on, the app adopts both into «From other Macs», typing reaches the tmux pane, a tmux
 * session that ends takes its adopted session with it, and one a person ends here is not adopted again — while tmux
 * keeps running it. Skipped where tmux is missing (the CI runner); T420 checks the parts without one.
 */

function which(program: string): string | null {
    const found = spawnSync('/bin/sh', ['-c', `command -v ${program}`], { encoding: 'utf8' })
    return found.status === 0 && found.stdout.trim() ? found.stdout.trim() : null
}

const TMUX = which('tmux')
const LABELLED = 'clim-4a7a0f51'
const BARE = 'clim-b0b0b0b0'
const LABEL_NAME = '리뷰 — from the MacBook'

interface Workspace { id: string; sessions: { id: string; name: string; hostTmux?: { name: string; from?: string }; aiControl?: unknown; sessionFolderId?: string }[] }

function readConfig(userDataDir: string): { workspaces: Workspace[]; sessionFolders?: { id: string; name: string }[]; hostSessions?: { enabled: boolean; dismissed: string[] } } {
    return JSON.parse(readFileSync(join(userDataDir, 'config.json'), 'utf8'))
}

function adopted(userDataDir: string): Workspace['sessions'] {
    return readConfig(userDataDir).workspaces.flatMap((workspace) => workspace.sessions).filter((session) => session.hostTmux)
}

test.describe('T421 host sessions — the host adopts what another Mac started here', () => {
    test.skip(!TMUX, 'tmux is not installed here')

    let root = ''
    let launch: LaunchResult | null = null
    const env: Record<string, string> = {}
    const tmux = (...args: string[]): { status: number | null; stdout: string } => {
        const result = spawnSync(TMUX!, ['-L', 'climanager', ...args], { env: { ...process.env, ...env }, encoding: 'utf8' })
        return { status: result.status, stdout: result.stdout }
    }

    test.beforeAll(() => {
        root = mkdtempSync(join(tmpdir(), 't421-'))
        const sockets = join(root, 'sockets')
        const climHome = join(root, 'clim-home')
        mkdirSync(sockets, { mode: 0o700 })
        mkdirSync(join(climHome, 'host-sessions'), { recursive: true, mode: 0o700 })
        Object.assign(env, { TMUX_TMPDIR: sockets, CLIMANAGER_HOME: climHome })
        const echo = 'while IFS= read -r line; do printf "GOT:%s\\n" "$line"; done'
        for (const name of [LABELLED, BARE]) {
            expect(tmux('-f', '/dev/null', 'new-session', '-d', '-s', name, '-x', '120', '-y', '40', `sh -c '${echo}'`).status).toBe(0)
        }
        writeFileSync(join(climHome, 'host-sessions', `${LABELLED}.json`), JSON.stringify({
            v: HOST_SESSION_LABEL_VERSION, sessionId: '4a7a0f51-1c2d-4e5f-8a9b-0c1d2e3f4a5b', name: LABEL_NAME, from: 'MacBook', at: 1
        }), { mode: 0o600 })
    })

    test.afterAll(async () => {
        if (launch) await closeApp(launch)
        if (TMUX) tmux('kill-server')
        if (root) rmSync(root, { recursive: true, force: true })
    })

    test('adopts both into «From other Macs», types into the pane, follows a tmux session that ends, and keeps a hand-ended one out', async () => {
        launch = await launchAppWithWorkspaces([
            { id: 'home', name: 'Home', path: homedir(), isHome: true, sessions: [{ id: 's-main', name: 'Main' }] }
        ], {
            config: { hostSessions: { enabled: true, dismissed: [] } },
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { ...env, CLIMANAGER_TEST_TMUX: TMUX!, CLIMANAGER_TEST_HOST_SESSIONS_MS: '700' }
        })
        const { page, userDataDir } = launch

        // adopted: both, with the label's name or the tmux name; no AI mark; in the folder
        await expect.poll(() => adopted(userDataDir).map((session) => session.hostTmux!.name).sort(), { timeout: 20_000 }).toEqual([BARE, LABELLED].sort())
        const sessions = adopted(userDataDir)
        const labelled = sessions.find((session) => session.hostTmux!.name === LABELLED)!
        const bare = sessions.find((session) => session.hostTmux!.name === BARE)!
        expect(labelled.name).toBe(LABEL_NAME)
        expect(labelled.hostTmux!.from).toBe('MacBook')
        expect(bare.name).toBe(BARE)
        expect(sessions.every((session) => session.aiControl === undefined)).toBe(true)
        const folder = readConfig(userDataDir).sessionFolders?.find((entry) => entry.name === HOST_SESSIONS_FOLDER_NAME)
        expect(folder).toBeTruthy()
        expect(sessions.every((session) => session.sessionFolderId === folder!.id)).toBe(true)
        await expect(page.getByText(LABEL_NAME).first()).toBeVisible({ timeout: 10_000 })

        // this Mac's Control API (and so its phone server, which lists the same store) sees it as an ordinary session
        const discovery = JSON.parse(readFileSync(join(env.CLIMANAGER_HOME, 'control-api.json'), 'utf8')) as { url: string; token: string }
        const listed = await fetch(`${discovery.url}/v1/sessions?scope=all`, { headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't421' } }).then((response) => response.json()) as { id: string; name: string }[]
        expect(listed.map((session) => session.id)).toEqual(expect.arrayContaining([labelled.id, bare.id]))

        // typing into the adopted session reaches the tmux pane on this Mac
        await page.waitForFunction((id) => Boolean((window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().includes(id)), labelled.id, { timeout: 20_000 })
        await expect.poll(() => tmux('list-clients', '-t', `=${LABELLED}`).stdout.trim().length, { timeout: 15_000 }).toBeGreaterThan(0)
        await writeToTerminal(page, labelled.id, 'hello-from-host\r')
        await expect.poll(() => tmux('capture-pane', '-p', '-t', `${LABELLED}:`).stdout, { timeout: 10_000 }).toContain('GOT:hello-from-host')

        // the tmux session ends on the other Mac's side → the adopted session goes with it
        expect(tmux('kill-session', '-t', `=${BARE}`).status).toBe(0)
        await expect.poll(() => adopted(userDataDir).map((session) => session.hostTmux!.name), { timeout: 15_000 }).toEqual([LABELLED])
        expect(readConfig(userDataDir).hostSessions?.dismissed ?? []).toEqual([])

        // a person ends the adopted one here: tmux keeps running it, and it is not adopted again
        expect(await page.evaluate(({ id }) => window.api.removeSession('home', id), { id: labelled.id })).toBe(true)
        await expect.poll(() => readConfig(userDataDir).hostSessions?.dismissed ?? [], { timeout: 10_000 }).toEqual([LABELLED])
        await page.waitForTimeout(2_500)
        expect(adopted(userDataDir)).toEqual([])
        expect(tmux('has-session', '-t', `=${LABELLED}`).status).toBe(0)

        // once that tmux session ends too, the dismissal is forgotten
        expect(tmux('kill-session', '-t', `=${LABELLED}`).status).toBe(0)
        await expect.poll(() => readConfig(userDataDir).hostSessions?.dismissed ?? [], { timeout: 10_000 }).toEqual([])
    })
})
