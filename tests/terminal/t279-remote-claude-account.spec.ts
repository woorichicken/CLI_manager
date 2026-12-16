import { test, expect, Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult, chooseSidebarView } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { REMOTE_CLAUDE_TOKEN_DIR, remoteTmuxSessionName, shQuote } from '../../src/shared/remoteSession'

/**
 * T279 — a remote host's Claude account in the app (decision 0021): a fake ssh host (`CLIMANAGER_TEST_SSH`) with
 * setup tokens, and a fake agent-swap (`CLIMANAGER_AGENT_SWAP_FAKE`, test mode only).
 *
 * Settings: set a host to «Follow aswap», another to one account; Check lists the host's tokens with each one's
 * login. A new session (the dialog and the API) gets the account agent-swap has active then — switching aswap
 * changes the next session, not the open one, whose agent keeps its token. No aswap, or a name with no file on
 * the host: the session opens without an account and says why. No token value is in config.json, the launchers,
 * the ssh/tmux argv, the API's answers or the screen.
 * `REAL_REMOTE_HOST=<ssh alias>` (+ `REAL_REMOTE_TOKEN=<name>`, default `work`) runs the real path: this Mac's ssh,
 * the host's login shell and tmux, «Follow aswap» answering that name — logged in, a reconnect reattaches the same
 * pane, and no token in the host's process list or tmux's environment.
 * `T279_SHOTS=<dir>` keeps captures; `T279_BEFORE=1` takes only the «before» captures (an older build) and stops.
 */

interface Discovery { url: string; token: string }

const SHOTS = process.env.T279_SHOTS
const BEFORE = process.env.T279_BEFORE === '1'
const fakeToken = (): string => ['sk', 'ant', 'oat01', 'T279', randomBytes(16).toString('hex')].join('-')
const sha = (value: string): string => createHash('sha256').update(value).digest('hex')

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

const stored = (userDataDir: string): any => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
const storedSession = (userDataDir: string, id: string): any =>
    (stored(userDataDir).workspaces as Array<{ sessions: any[] }>).flatMap(w => w.sessions).find(s => s.id === id)

/** Every file under a folder, read as text — to show a value is in none of them. */
function allText(dir: string): string {
    if (!fs.existsSync(dir)) return ''
    return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => { try { return fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8') } catch { return '' } })
        .join('\n')
}

async function controlApi(home: string): Promise<<T = any>(method: string, route: string, body?: unknown) => Promise<{ status: number; json: T; text: string }>> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as Discovery
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't279' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null, text }
    }
}

test.describe('T279 remote Claude account', () => {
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

    test('follow aswap and one account: Settings, Check, new sessions get the token as env only; open ones keep theirs', async () => {
        test.setTimeout(180_000)
        box = sandbox()
        const tokens = { work: fakeToken(), personal: fakeToken() }
        const tokenDir = path.join(box.home, REMOTE_CLAUDE_TOKEN_DIR)
        fs.mkdirSync(tokenDir, { recursive: true, mode: 0o700 })
        for (const [name, value] of Object.entries(tokens)) fs.writeFileSync(path.join(tokenDir, `token-${name}`), `${value}\n`, { mode: 0o600 })
        // the host's claude: logged in only with the work token (personal's is «expired»); its answer names the account
        fs.writeFileSync(path.join(box.home, 'good'), tokens.work)
        fs.writeFileSync(path.join(box.bin, 'claude'), [
            '#!/bin/sh',
            'case "$1" in',
            '  --version) echo "2.1.999 (Claude Code)" ;;',
            `  auth) if [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ] && [ "$CLAUDE_CODE_OAUTH_TOKEN" = "$(cat "$HOME/good")" ]; then printf '{"loggedIn": true, "authMethod": "oauth_token", "email": "w@example.com"}\\n'; else printf '{"loggedIn": false, "authMethod": "none"}\\n'; fi ;;`,
            'esac'
        ].join('\n'), { mode: 0o755 })

        // agent-swap on this Mac: a fake login shell answering `aswap status --json` from a file the test switches
        const swap = temp('climanager-t279-swap-')
        const statusFile = path.join(swap, 'status.json')
        const setActive = (alias: string): void => fs.writeFileSync(statusFile, JSON.stringify({ schemaVersion: 1, active: { number: 1, alias, email: 'a@example.com' }, totalManagedAccounts: 2 }))
        setActive('work')
        const fakeShell = path.join(swap, 'fake-login-shell')
        fs.writeFileSync(fakeShell, [
            '#!/bin/sh',
            `[ -f ${shQuote(path.join(swap, 'gone'))} ] && exit 127`,
            `[ -f ${shQuote(path.join(swap, 'slow'))} ] && sleep 2`,
            `case "$3" in *"aswap status --json"*) cat ${shQuote(statusFile)} ;; *) exit 9 ;; esac`
        ].join('\n'), { mode: 0o755 })

        // a Mac home of its own: no ssh config of the person's is read or shown
        const macHome = temp('climanager-t279-home-')
        const apiHome = temp('climanager-t279-api-')
        const folder = temp('climanager-t279-ws-')
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t279', name: 'T279 project', path: folder, sessions: [{ id: 's-local', name: 'T279 local' }] }],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'fakehost', enabled: true, createdAt: 1 }] },
                env: { HOME: macHome, CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_AGENT_SWAP_FAKE: fakeShell }
            }
        )
        const { page, userDataDir } = ctx
        await page.setViewportSize({ width: 1280, height: 860 })
        await chooseSidebarView(page, 'list')
        const api = await controlApi(apiHome)

        await page.locator('button[title^="Settings"]').first().click()
        await page.locator('.w-\\[800px\\]').getByTestId('settings-category-remote-hosts').click()
        const row = page.locator('[data-remote-host="h-mini"]')
        await expect(row).toBeVisible()
        await shot(page, 'before-settings')
        if (BEFORE) {
            await row.getByTestId('remote-host-edit').click()
            await page.waitForTimeout(300)
            await shot(page, 'before-form')
            return
        }

        // Settings: the help, then «Follow aswap» on Mini
        await expect(page.getByTestId('remote-hosts-account-help')).toContainText('claude setup-token')
        await expect(page.getByTestId('remote-hosts-account-help')).toContainText('agent-swap on this Mac')
        await row.getByTestId('remote-host-edit').click()
        await expect(page.getByTestId('remote-host-account')).toHaveValue('none')
        await page.getByTestId('remote-host-account').selectOption('aswap')
        await expect(page.getByTestId('remote-host-account-hint')).toContainText('agent-swap has active')
        await shot(page, 'after-form-aswap')
        await page.getByTestId('remote-host-save').click()
        await expect(page.getByTestId('remote-host-form')).toHaveCount(0)
        await expect(row.getByTestId('remote-host-row-account')).toHaveText('Claude: follows aswap on this Mac')
        expect(stored(userDataDir).remoteHosts[0].claudeAccount).toEqual({ mode: 'aswap' })

        // a second host on one account: a bad name cannot be saved
        await page.getByTestId('remote-host-add').click()
        await page.getByTestId('remote-host-name').fill('Mini work')
        await page.getByTestId('remote-host-target').fill('fakehost:22')
        await page.getByTestId('remote-host-account').selectOption('fixed')
        await page.getByTestId('remote-host-account-name').fill('work;rm')
        await expect(page.getByTestId('remote-host-save')).toBeDisabled()
        await page.getByTestId('remote-host-account-name').fill('work')
        await expect(page.getByTestId('remote-host-account-hint')).toContainText('token-work on the host')
        await page.getByTestId('remote-host-save').click()
        await expect(page.getByTestId('remote-host-form')).toHaveCount(0)
        const workId = stored(userDataDir).remoteHosts[1].id as string
        expect(stored(userDataDir).remoteHosts[1].claudeAccount).toEqual({ mode: 'fixed', name: 'work' })

        // Check: the screen shows connection lines only (2026-12-15) — the tokens' logins are in the API's check below
        await row.getByTestId('remote-host-check').click()
        await expect(row.getByTestId('remote-host-check-result')).toHaveAttribute('data-connected', 'true', { timeout: 20_000 })
        await expect(row.locator('[data-line="tokens"]')).toHaveCount(0)
        await shot(page, 'after-check')
        const bodyText = await page.locator('body').innerText()
        for (const value of Object.values(tokens)) expect(bodyText).not.toContain(value)
        expect(bodyText).not.toContain('example.com')

        // the API shows the choice only
        const listed = await api('GET', '/v1/hosts')
        expect(listed.json.hosts.map((h: any) => h.claudeAccount)).toEqual([{ mode: 'aswap' }, { mode: 'fixed', name: 'work' }])
        const checked = await api('POST', '/v1/hosts/Mini/check')
        expect(checked.json.check.claudeTokens).toEqual([{ name: 'personal', loggedIn: false }, { name: 'work', loggedIn: true }])

        // New session (the dialog) on Mini while aswap has «work» active
        await page.locator('.w-\\[800px\\] button', { hasText: 'Cancel' }).last().click()
        await page.getByTestId('all-sessions-new-session').click()
        const where = page.locator('[data-new-session-host]')
        await expect(where.locator('option')).toHaveText(['This Mac', 'Mini (ssh)', 'Mini work (ssh)'])
        await where.selectOption('h-mini')
        await page.locator('[data-related-new-name]').fill('T279 first')
        await page.locator('[data-related-new-create]').click()
        await expect(page.locator('[data-new-session-dialog]')).toHaveCount(0)
        const firstId = (await page.locator('[data-session-item]', { hasText: 'T279 first' }).first().getAttribute('data-session-item'))!
        expect(storedSession(userDataDir, firstId).remote.claudeAccount).toEqual({ via: 'aswap', name: 'work' })

        // the shell in the pane (after the account lines) has the token: a hash proves it without printing it
        const hashOf = async (id: string, file: string): Promise<string> => {
            const out = path.join(box!.home, file)
            await expect.poll(async () => (await api('POST', `/v1/sessions/${id}/input`, { text: `printf '%s' "$CLAUDE_CODE_OAUTH_TOKEN" | shasum -a 256 | cut -c1-64 > ${shQuote(out)}` })).status, { timeout: 15_000 }).toBe(200)
            await expect.poll(() => fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim() : '', { timeout: 10_000 }).toMatch(/^[0-9a-f]{64}$/)
            return fs.readFileSync(out, 'utf8').trim()
        }
        expect(await hashOf(firstId, 'first-1')).toBe(sha(tokens.work))

        // aswap switches to «personal»: the next session follows, the open one keeps «work»
        setActive('personal')
        const second = await api('POST', '/v1/sessions', { path: folder, host: 'Mini', name: 'T279 second' })
        expect(second.status).toBe(200)
        expect(second.json.session.remote.claudeAccount).toEqual({ via: 'aswap', name: 'personal', note: null })
        expect(await hashOf(second.json.session.id, 'second')).toBe(sha(tokens.personal))
        expect(await hashOf(firstId, 'first-2')).toBe(sha(tokens.work))
        expect(storedSession(userDataDir, firstId).remote.claudeAccount).toEqual({ via: 'aswap', name: 'work' })

        // one account, whatever aswap says
        const fixed = await api('POST', '/v1/sessions', { path: folder, host: workId, name: 'T279 fixed' })
        expect(fixed.json.session.remote.claudeAccount).toEqual({ via: 'fixed', name: 'work', note: null })
        expect(await hashOf(fixed.json.session.id, 'fixed')).toBe(sha(tokens.work))

        // aswap missing: the session opens anyway, without an account, and says why (API note, a line in the pane)
        fs.writeFileSync(path.join(swap, 'gone'), '')
        const noSwap = await api('POST', '/v1/sessions', { path: folder, host: 'Mini', name: 'T279 no aswap' })
        expect(noSwap.status).toBe(200)
        expect(noSwap.json.session.remote.claudeAccount).toEqual({ via: 'aswap', name: null, note: 'aswap_missing' })
        expect(noSwap.json.note).toContain('Started without a Claude account: agent-swap (aswap) is not installed on this Mac.')
        expect(await hashOf(noSwap.json.session.id, 'noswap')).toBe(sha(''))
        await expect.poll(async () => (await api('GET', `/v1/sessions/${noSwap.json.session.id}/output?mode=tail`)).json?.lines?.join('\n') ?? '', { timeout: 10_000 })
            .toContain('[CLI Manager] Claude account: agent-swap (aswap) is not installed on this Mac — this session has none.')
        fs.rmSync(path.join(swap, 'gone'))

        // a name with no file on the host: the same, said by the host
        setActive('solhun')
        const noFile = await api('POST', '/v1/sessions', { path: folder, host: 'Mini', name: 'T279 no file' })
        expect(noFile.json.session.remote.claudeAccount).toEqual({ via: 'aswap', name: 'solhun', note: null })
        expect(await hashOf(noFile.json.session.id, 'nofile')).toBe(sha(''))
        await expect.poll(async () => (await api('GET', `/v1/sessions/${noFile.json.session.id}/output?mode=tail`)).json?.lines?.join('\n') ?? '', { timeout: 10_000 })
            .toContain('no ~/.config/climanager-tokens/token-solhun on this host')

        // a host with no account runs as before
        const plain = await api('POST', '/v1/sessions', { path: folder, host: 'other-host', name: 'T279 plain' })
        expect(plain.json.session.remote.claudeAccount).toBeNull()

        // the dialog cannot hand main an account: the entry decides
        const forged = await page.evaluate(async () => (window as any).api.addSession('ws-t279', 'regular', undefined, undefined, 'T279 forged', undefined, { hostId: 'h-mini', claudeAccount: { via: 'fixed', name: 'personal' } }))
        expect(forged.success).toBe(true)
        expect(storedSession(userDataDir, forged.data.id).remote.claudeAccount).toEqual({ via: 'aswap', name: 'solhun' })

        // a session made while «Follow aswap» waits on agent-swap is not saved over (independent review 2026-12-03)
        fs.writeFileSync(path.join(swap, 'slow'), '')
        const [slowA, quickB] = await page.evaluate(async () => {
            const api = (window as any).api
            const a = api.addSession('ws-t279', 'regular', undefined, undefined, 'T279 slow A', undefined, { hostId: 'h-mini' })
            await new Promise((resolve) => setTimeout(resolve, 300))
            const b = await api.addSession('ws-t279', 'regular', undefined, undefined, 'T279 quick B')
            return [await a, b]
        })
        fs.rmSync(path.join(swap, 'slow'))
        expect(slowA.success && quickB.success).toBe(true)
        expect(storedSession(userDataDir, slowA.data.id)).toBeTruthy()
        expect(storedSession(userDataDir, quickB.data.id)).toBeTruthy()

        // no token value anywhere the app writes or says: config.json, launchers, ssh/tmux argv, API answers, screen
        const everywhere = [allText(userDataDir), allText(apiHome), fs.readFileSync(box.log, 'utf8'), listed.text, checked.text, second.text, fixed.text,
            await page.locator('body').innerText()].join('\n')
        for (const value of Object.values(tokens)) expect(everywhere).not.toContain(value)
        expect(allText(path.join(apiHome, 'remote'))).toContain('token-work')
    })

    test('real host (REAL_REMOTE_HOST): Follow aswap logs Claude in through the real launcher; a reconnect keeps the pane', async () => {
        test.skip(!process.env.REAL_REMOTE_HOST, 'set REAL_REMOTE_HOST=<ssh alias> (tokens under ~/.config/climanager-tokens there)')
        test.setTimeout(180_000)
        const host = process.env.REAL_REMOTE_HOST!
        const name = process.env.REAL_REMOTE_TOKEN ?? 'work'
        const ssh = (command: string): string => {
            try {
                return execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, `exec "$SHELL" -lc ${shQuote(command)}`], { encoding: 'utf8' })
            } catch (error) {
                return String((error as { stdout?: string }).stdout ?? '')
            }
        }
        // agent-swap answers the token's name (test mode never asks the person's own)
        const swap = temp('climanager-t279-real-swap-')
        const fakeShell = path.join(swap, 'fake-login-shell')
        fs.writeFileSync(fakeShell, `#!/bin/sh\nprintf '%s\\n' ${shQuote(JSON.stringify({ schemaVersion: 1, active: { alias: name } }))}\n`, { mode: 0o755 })
        const apiHome = temp('climanager-t279-real-api-')
        const folder = temp('climanager-t279-real-ws-')
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t279r', name: 'T279 real', path: folder, sessions: [] }],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                config: { remoteHosts: [{ id: 'h-real', name: 'Real', target: host, enabled: true, createdAt: 1, claudeAccount: { mode: 'aswap' } }] },
                env: { CLIMANAGER_HOME: apiHome, CLIMANAGER_AGENT_SWAP_FAKE: fakeShell },
                noTerminals: true
            }
        )
        const api = await controlApi(apiHome)
        const opened = await api('POST', '/v1/sessions', { path: folder, host: 'Real', name: 'T279 real', focus: true })
        expect(opened.status).toBe(200)
        expect(opened.json.session.remote.claudeAccount).toEqual({ via: 'aswap', name, note: null })
        const id = opened.json.session.id as string
        const tmuxName = remoteTmuxSessionName(id)
        try {
            await expect.poll(() => ssh('tmux -L climanager ls 2>/dev/null'), { timeout: 30_000 }).toContain(tmuxName)
            await expect(ctx.page.locator(`[data-session-item="${id}"] [data-session-host]`)).toHaveAttribute('data-remote-state', 'connected', { timeout: 20_000 })
            const screen = async (): Promise<string> => (await api('GET', `/v1/sessions/${id}/output?mode=screen`)).json?.lines?.join('\n') ?? ''
            const login = `claude auth status --json 2>/dev/null | grep -o '"loggedIn": *[a-z]*' | sed 's/^/LOGIN-/'`
            await expect.poll(async () => (await api('POST', `/v1/sessions/${id}/input`, { text: login })).status, { timeout: 20_000 }).toBe(200)
            await expect.poll(screen, { timeout: 30_000 }).toContain('LOGIN-"loggedIn": true')
            // no token in the host's process list or our tmux server's environment
            expect(ssh(`ps -axww -o command= | grep -c '[s]k-ant-'; tmux -L climanager show-environment -g 2>/dev/null | grep -c CLAUDE_CODE_OAUTH_TOKEN`).trim().split('\n')).toEqual(['0', '0'])
            // a reconnect (wake after a long sleep) reattaches the same pane: the command is not run again
            await api('POST', `/v1/sessions/${id}/input`, { text: 'CLIM_PANE=kept-across-reconnect' })
            const sshPidFile = path.join(apiHome, 'remote', `${id}.sh.ssh`)
            const firstSsh = fs.readFileSync(sshPidFile, 'utf8').trim()
            expect(firstSsh).toMatch(/^\d+$/)
            await ctx.app.evaluate(() => (globalThis as { __remoteWoke?: (ms: number) => void }).__remoteWoke?.(60_000))
            // a new ssh really dialled in (the launcher wrote its pid)
            await expect.poll(() => (fs.existsSync(sshPidFile) ? fs.readFileSync(sshPidFile, 'utf8').trim() : ''), { timeout: 15_000 })
                .toMatch(new RegExp(`^(?!${firstSsh}$)\\d+$`))
            await expect(ctx.page.locator(`[data-session-item="${id}"] [data-session-host]`)).toHaveAttribute('data-remote-state', 'connected', { timeout: 30_000 })
            await expect.poll(async () => (await api('POST', `/v1/sessions/${id}/input`, { text: `echo "PANE-$CLIM_PANE"; ${login.replace('LOGIN-', 'AGAIN-')}` })).status, { timeout: 20_000 }).toBe(200)
            await expect.poll(screen, { timeout: 30_000 }).toContain('PANE-kept-across-reconnect')
            await expect.poll(screen, { timeout: 30_000 }).toContain('AGAIN-"loggedIn": true')
            await shot(ctx.page, 'real-host')
            expect((await screen()) + fs.readFileSync(path.join(apiHome, 'remote', `${id}.sh`), 'utf8')).not.toMatch(/sk-ant-/)
            expect((await api('DELETE', `/v1/sessions/${id}`)).status).toBe(200)
            await expect.poll(() => ssh('tmux -L climanager ls 2>/dev/null'), { timeout: 20_000 }).not.toContain(tmuxName)
        } finally {
            ssh(`tmux -L climanager kill-session -t ${tmuxName} 2>/dev/null`)
        }
    })
})
