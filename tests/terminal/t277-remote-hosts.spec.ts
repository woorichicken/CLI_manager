import { test, expect, Page } from '@playwright/test'
import { chmodSync } from 'fs'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult, chooseSidebarView } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { remoteTmuxSessionName } from '../../src/shared/remoteSession'

/**
 * T277 — Settings › Remote hosts in the app (decision 0021), against a fake ssh host (`CLIMANAGER_TEST_SSH`).
 *
 * With no hosts, New session's Where offers «Add a remote host…», which opens the Settings tab. There: import an
 * ssh config alias (the file is only read), add one with a port, refuse a bad target and a taken name, Check (tmux,
 * claude, the login), edit, turn off. New session's Where lists only the hosts that are on and fills in the folder.
 * The Control API lists them, refuses a host that is off (also by its raw destination), still opens an alias in no
 * entry, and Checks. Turning off and deleting a host leaves the session open on it running.
 * `T277_SHOTS=<dir>` keeps captures; `T277_BEFORE=1` takes only the «before» captures (an older build) and stops.
 */

interface Discovery { url: string; token: string }

const SHOTS = process.env.T277_SHOTS
const BEFORE = process.env.T277_BEFORE === '1'
/** The app the Check looks for on the fake host (`CLIMANAGER_TEST_HOST_APP`): a fake under its ~/Applications. */
const HOST_APP = 'T277 Product'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

const stored = (userDataDir: string): any => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
const storedSession = (userDataDir: string, id: string): any =>
    (stored(userDataDir).workspaces as Array<{ sessions: any[] }>).flatMap(w => w.sessions).find(s => s.id === id)

async function controlApi(home: string): Promise<<T = any>(method: string, route: string, body?: unknown) => Promise<{ status: number; json: T }>> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as Discovery
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't277' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

test.describe('T277 remote hosts', () => {
    let ctx: LaunchResult | undefined
    let box: Sandbox | undefined
    const temps: string[] = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        if (box) fs.rmSync(box.root, { recursive: true, force: true })
        box = undefined
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('Settings: import, add, Check, edit, turn off, delete — and Where, the API and open sessions follow', async () => {
        test.setTimeout(180_000)
        box = sandbox()
        fs.mkdirSync(path.join(box.home, 'proj'))
        // the host's claude, logged out (as over ssh); its auth output carries an email that must not reach the app
        fs.writeFileSync(path.join(box.bin, 'claude'), [
            '#!/bin/sh',
            'case "$1" in',
            '  --version) echo "2.1.335 (Claude Code)" ;;',
            `  auth) printf '{"loggedIn": false, "authMethod": "none", "email": "person@example.com"}\\n'; exit 1 ;;`,
            'esac'
        ].join('\n'))
        chmodSync(path.join(box.bin, 'claude'), 0o755)
        // CLI Manager on the host: an Info.plist and a bridge whose probe says the daemon is there
        const hostApp = path.join(box.home, 'Applications', `${HOST_APP}.app`, 'Contents')
        fs.mkdirSync(path.join(hostApp, 'MacOS'), { recursive: true })
        fs.writeFileSync(path.join(hostApp, 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>1.49.0</string></dict></plist>\n')
        fs.writeFileSync(path.join(hostApp, 'MacOS', HOST_APP), '#!/bin/sh\ncase "$*" in *--probe*) echo ok ;; esac\n')
        chmodSync(path.join(hostApp, 'MacOS', HOST_APP), 0o755)
        const macHome = temp('climanager-t277-home-')
        fs.mkdirSync(path.join(macHome, '.ssh'))
        const sshConfig = 'Host *\n  ServerAliveInterval 30\nHost fakehost other-host\n  HostName 127.0.0.1\n'
        fs.writeFileSync(path.join(macHome, '.ssh', 'config'), sshConfig)
        const apiHome = temp('climanager-t277-api-')
        const folder = temp('climanager-t277-ws-')

        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t277', name: 'T277 project', path: folder, sessions: [{ id: 's-local', name: 'T277 local' }] }],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                env: { HOME: macHome, CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_TEST_HOST_APP: HOST_APP }
            }
        )
        const { page, userDataDir } = ctx
        await page.setViewportSize({ width: 1280, height: 860 })
        await chooseSidebarView(page, 'list')

        // No hosts yet: Where says how to add one (v1.43.0 listed the ssh config here).
        await page.getByTestId('all-sessions-new-session').click()
        await expect(page.locator('[data-new-session-dialog]')).toBeVisible()
        await page.waitForTimeout(500)
        await shot(page, 'before-dialog')
        if (BEFORE) {
            await page.keyboard.press('Escape')
            await expect(page.locator('[data-new-session-dialog]')).toHaveCount(0)
            await page.locator('button[title^="Settings"]').first().click()
            await page.waitForTimeout(600)
            await shot(page, 'before-settings')
            return
        }
        await expect(page.locator('[data-new-session-host]')).toHaveCount(0)
        await page.locator('[data-new-session-add-host]').click()
        await expect(page.locator('[data-new-session-dialog]')).toHaveCount(0)
        const settings = page.getByTestId('remote-hosts-settings')
        await expect(settings).toBeVisible()
        await expect(page.getByTestId('remote-hosts-empty')).toBeVisible()
        await shot(page, 'after-settings-empty')

        // Import: the ssh config's aliases (not the * pattern) — the file is only read.
        const imports = page.getByTestId('remote-host-import')
        expect(await imports.evaluateAll(els => els.map(el => el.getAttribute('data-alias')))).toEqual(['fakehost', 'other-host'])
        await page.locator('[data-testid="remote-host-import"][data-alias="fakehost"]').click()
        await expect(page.getByTestId('remote-host-target')).toHaveValue('fakehost')
        await page.getByTestId('remote-host-name').fill('Fake host')
        await page.getByTestId('remote-host-cwd').fill('~/proj')
        await page.getByTestId('remote-host-save').click()
        await expect(page.getByTestId('remote-host-form')).toHaveCount(0)
        await expect(page.locator('[data-testid="remote-host-import"][data-alias="fakehost"]')).toHaveCount(0)
        expect(fs.readFileSync(path.join(macHome, '.ssh', 'config'), 'utf8')).toBe(sshConfig)

        // Add one with a user and a port; a bad target cannot be saved, a taken name is refused by main.
        await page.getByTestId('remote-host-add').click()
        await page.getByTestId('remote-host-name').fill('Port host')
        await page.getByTestId('remote-host-target').fill('-oProxyCommand=touch /tmp/x')
        await expect(page.getByTestId('remote-host-destination')).toHaveText('Not an ssh target this app accepts.')
        await expect(page.getByTestId('remote-host-save')).toBeDisabled()
        await page.getByTestId('remote-host-target').fill('bob@fakehost:2222')
        await expect(page.getByTestId('remote-host-destination')).toHaveText('ssh ssh://bob@fakehost:2222')
        await page.getByTestId('remote-host-name').fill('fake HOST')
        await page.getByTestId('remote-host-save').click()
        await expect(page.getByTestId('remote-host-error')).toHaveText('Another host already has this name.')
        await page.getByTestId('remote-host-name').fill('Port host')
        await shot(page, 'after-add-form')
        await page.getByTestId('remote-host-save').click()
        await expect(page.getByTestId('remote-host-form')).toHaveCount(0)
        const hosts = (): any[] => stored(userDataDir).remoteHosts
        expect(hosts().map((h: any) => [h.name, h.target, h.defaultCwd ?? null, h.enabled])).toEqual([
            ['Fake host', 'fakehost', '~/proj', true],
            ['Port host', 'bob@fakehost:2222', null, true]
        ])
        const fakeId = hosts()[0].id as string
        const portId = hosts()[1].id as string
        const row = (id: string) => page.locator(`[data-remote-host="${id}"]`)

        // Check: connection, tmux, claude, codex (not there), the login — and no email.
        await row(fakeId).getByTestId('remote-host-check').click()
        const result = row(fakeId).getByTestId('remote-host-check-result')
        await expect(result).toHaveAttribute('data-connected', 'true', { timeout: 20_000 })
        const line = (name: string) => row(fakeId).locator(`[data-testid="remote-host-check-line"][data-line="${name}"]`)
        await expect(line('tmux')).toContainText('tmux 3.8-fake')
        // agent lines (Claude Code, Codex, login, tokens) stay in the API's check, not on this screen (2026-12-15)
        for (const name of ['claude', 'codex', 'login', 'tokens']) await expect(line(name)).toHaveCount(0)
        // CLI Manager there (decision 0024): its version and what its bridge probe answered
        await expect(line('cli-manager')).toContainText('1.49.0 · ready for sessions from this Mac')
        await expect(line('cli-manager')).toHaveAttribute('data-tone', 'ok')
        // Ready and nobody chose: the Check turns «Open new sessions in CLI Manager» on (0024, 2026-12-15) and says so
        await expect(line('cli-manager-on')).toContainText('Turned on «Open new sessions in CLI Manager»')
        await expect.poll(() => hosts()[0].runsCliManager).toBe(true)
        await expect(row(fakeId).getByTestId('remote-host-row-runs-cli-manager')).toHaveText('Sessions run in CLI Manager there')
        await expect(settings).not.toContainText('example.com')
        await shot(page, 'after-check')
        // The person turns it off: stored as false, and the next ready Check leaves it off
        await row(fakeId).getByTestId('remote-host-edit').click()
        await expect(page.getByTestId('remote-host-runs-cli-manager')).toBeChecked()
        await page.getByTestId('remote-host-runs-cli-manager').uncheck()
        await page.getByTestId('remote-host-save').click()
        await expect.poll(() => hosts()[0].runsCliManager).toBe(false)
        await expect(row(fakeId).getByTestId('remote-host-row-runs-cli-manager')).toHaveCount(0)
        await row(fakeId).getByTestId('remote-host-check').click()
        await expect(line('cli-manager')).toContainText('ready for sessions from this Mac', { timeout: 20_000 })
        await expect(line('cli-manager-on')).toHaveCount(0)
        expect(hosts()[0].runsCliManager).toBe(false)
        // a host ssh cannot reach says ssh's words
        fs.writeFileSync(path.join(box.root, 'fail-hosts'), 'ssh://bob@fakehost:2222\n')
        await row(portId).getByTestId('remote-host-check').click()
        await expect(row(portId).getByTestId('remote-host-check-result')).toHaveAttribute('data-connected', 'false', { timeout: 20_000 })
        fs.rmSync(path.join(box.root, 'fail-hosts'))

        // Edit: the port changes, the rest stays. A Check still on its way when the target changes never shows its
        // answer under the new target (independent review 2026-12-03).
        fs.writeFileSync(path.join(box.root, 'ssh-hold'), '')
        await row(portId).getByTestId('remote-host-check').click()
        await expect(row(portId).getByTestId('remote-host-check')).toHaveText('Checking…')
        await row(portId).getByTestId('remote-host-edit').click()
        await page.getByTestId('remote-host-target').fill('bob@fakehost:2200')
        await page.getByTestId('remote-host-save').click()
        await expect(row(portId).getByTestId('remote-host-row-target')).toHaveText('bob@fakehost:2200')
        fs.rmSync(path.join(box.root, 'ssh-hold'))
        await page.waitForTimeout(2_000)
        await expect(row(portId).getByTestId('remote-host-check-result')).toHaveCount(0)
        await expect(row(portId).getByTestId('remote-host-check')).toHaveText('Check')
        expect(hosts()[1]).toMatchObject({ id: portId, name: 'Port host', target: 'bob@fakehost:2200', enabled: true })

        // The API: the list, a session on the port host (the URI reaches ssh), then that host turned off.
        const api = await controlApi(apiHome)
        const listed = await api('GET', '/v1/hosts')
        expect(listed.status).toBe(200)
        expect(listed.json.hosts).toEqual([
            { id: fakeId, name: 'Fake host', target: 'fakehost', destination: 'fakehost', defaultCwd: '~/proj', enabled: true, claudeAccount: { mode: 'none' }, addedBy: 'user', runsCliManager: false },
            { id: portId, name: 'Port host', target: 'bob@fakehost:2200', destination: 'ssh://bob@fakehost:2200', defaultCwd: null, enabled: true, claudeAccount: { mode: 'none' }, addedBy: 'user', runsCliManager: false }
        ])
        const onPort = await api('POST', '/v1/sessions', { path: folder, host: 'Port host', name: 'T277 port' })
        expect(onPort.status, JSON.stringify(onPort.json)).toBe(200)
        expect(onPort.json.session.remote).toEqual({ host: 'ssh://bob@fakehost:2200', cwd: null, hostId: portId, claudeAccount: null, runsIn: 'tmux' })
        const portSession = onPort.json.session.id as string
        await expect.poll(() => fs.readFileSync(box!.log, 'utf8'), { timeout: 15_000 }).toContain('ssh-t ssh://bob@fakehost:2200')
        await expect(page.locator(`[data-session-item="${portSession}"] [data-session-host="ssh://bob@fakehost:2200"]`)).toContainText('fakehost')

        await row(portId).getByTestId('remote-host-enabled').click()
        await expect(row(portId)).toHaveAttribute('data-enabled', 'false')
        expect(hosts()[1].enabled).toBe(false)
        await shot(page, 'after-list')
        for (const host of ['Port host', portId, 'bob@fakehost:2200', 'ssh://bob@fakehost:2200']) {
            const refused = await api('POST', '/v1/sessions', { path: folder, host })
            expect(refused.status, host).toBe(409)
            expect(refused.json.error.code).toBe('host_disabled')
        }
        // an alias in no entry still opens (v1.43.0 callers); a listed host gives its folder
        const unlisted = await api('POST', '/v1/sessions', { path: folder, host: 'other-host', name: 'T277 unlisted' })
        expect(unlisted.status, JSON.stringify(unlisted.json)).toBe(200)
        expect(unlisted.json.session.remote).toEqual({ host: 'other-host', cwd: null, hostId: null, claudeAccount: null, runsIn: 'tmux' })
        const checked = await api('POST', `/v1/hosts/${encodeURIComponent('Fake host')}/check`)
        expect(checked.status).toBe(200)
        expect(checked.json.check).toMatchObject({ connected: true, tmux: 'tmux 3.8-fake', claudeLogin: 'logged-out' })
        expect(JSON.stringify(checked.json)).not.toContain('example.com')
        expect((await api('POST', '/v1/hosts/nope/check')).status).toBe(404)
        // the API edits the person's entries too (0021 amended 2026-12-11); the mark still says who added them
        const sameFolder = await api('POST', `/v1/hosts/${encodeURIComponent('Fake host')}`, { defaultCwd: '~/proj' })
        expect(sameFolder.status).toBe(200)
        expect(sameFolder.json.host).toMatchObject({ name: 'Fake host', defaultCwd: '~/proj', addedBy: 'user' })

        // Close Settings: Where lists the hosts that are on and fills in the entry's folder.
        await page.locator('.w-\\[800px\\] button', { hasText: 'Cancel' }).last().click()
        await expect(settings).toHaveCount(0)
        await page.getByTestId('all-sessions-new-session').click()
        const where = page.locator('[data-new-session-host]')
        // the list arrives from main a moment after the dialog opens
        await expect(where.locator('option')).toHaveText(['This Mac', 'Fake host (ssh)'])
        await where.selectOption(fakeId)
        await expect(page.locator('[data-new-session-remote-cwd]')).toHaveValue('~/proj')
        await page.locator('[data-related-new-name]').fill('T277 remote')
        await shot(page, 'after-dialog')
        await page.locator('[data-related-new-create]').click()
        await expect(page.locator('[data-new-session-dialog]')).toHaveCount(0)
        const remoteId = await page.locator('[data-session-item]', { hasText: 'T277 remote' }).first().getAttribute('data-session-item')
        expect(storedSession(userDataDir, remoteId!).remote).toEqual({ host: 'fakehost', cwd: '~/proj', hostId: fakeId })
        await expect.poll(() => fs.readFileSync(box!.log, 'utf8'), { timeout: 15_000 }).toContain(`tmux-arg ${remoteTmuxSessionName(remoteId!)}`)
        await expect.poll(async () => (await api('POST', `/v1/sessions/${remoteId}/input`, { text: 'echo "AT-$(pwd)"' })).status, { timeout: 15_000 }).toBe(200)
        await expect.poll(async () => (await api('GET', `/v1/sessions/${remoteId}/output?mode=tail`)).json?.lines?.join('\n') ?? '', { timeout: 10_000 })
            .toContain(`AT-${path.join(box.home, 'proj')}`)

        // Turn the host off and delete it: the session on it keeps running, nothing is killed there.
        await page.locator('button[title^="Settings"]').first().click()
        await page.locator('.w-\\[800px\\]').getByTestId('settings-category-remote-hosts').click()
        await row(fakeId).getByTestId('remote-host-enabled').click()
        await expect(row(fakeId)).toHaveAttribute('data-enabled', 'false')
        await row(fakeId).getByTestId('remote-host-delete').click()
        await expect(row(fakeId).getByTestId('remote-host-delete')).toHaveAttribute('data-state', 'confirm')
        await row(fakeId).getByTestId('remote-host-delete').click()
        await expect(row(fakeId)).toHaveCount(0)
        expect(hosts().map((h: any) => h.id)).toEqual([portId])
        // the alias is offered for import again
        await expect(page.locator('[data-testid="remote-host-import"][data-alias="fakehost"]')).toBeVisible()
        await page.locator('.w-\\[800px\\] button', { hasText: 'Cancel' }).last().click()

        const killedBefore = fs.readFileSync(box.log, 'utf8')
        expect(killedBefore).not.toContain(`killed ${remoteTmuxSessionName(remoteId!)}`)
        expect((await api('POST', `/v1/sessions/${remoteId}/input`, { text: 'echo "STILL-$((40+2))"' })).status).toBe(200)
        await expect.poll(async () => (await api('GET', `/v1/sessions/${remoteId}/output?mode=tail`)).json?.lines?.join('\n') ?? '', { timeout: 10_000 }).toContain('STILL-42')
        expect(storedSession(userDataDir, remoteId!).remote).toEqual({ host: 'fakehost', cwd: '~/proj', hostId: fakeId })
        await expect(page.locator(`[data-session-item="${remoteId}"] [data-session-host="fakehost"]`)).toBeVisible()
        // with the entry gone, Where offers only the host that is off → nothing: the «Add» link again
        await page.getByTestId('all-sessions-new-session').click()
        await expect(page.locator('[data-new-session-host]')).toHaveCount(0)
        await expect(page.locator('[data-new-session-add-host]')).toBeVisible()
        await shot(page, 'after-dialog-none-on')
    })
})
