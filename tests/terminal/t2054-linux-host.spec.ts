import { test, expect } from '@playwright/test'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { createServer, type Socket } from 'net'
import { alive, QuitApp } from './fixtures/quit-app'
import { join } from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { sandbox } from './fixtures/fake-ssh-host'
import { controlApi } from './fixtures/control-api'
import { CHECK_SENTINEL } from '../../src/main/RemoteHostCheck'

test('T2054 Settings, REST and MCP show the same Linux Check and ssh advice', async () => {
    const box = sandbox({ tmux: false })
    const apiHome = join(box.root, 'api')
    const ssh = join(box.bin, 'ssh')
    const shots = process.env.T2054_SHOTS
    mkdirSync(apiHome)
    let app: LaunchResult | undefined
    try {
        writeFileSync(ssh, `#!/bin/sh
cat <<'ANSWER'
${CHECK_SENTINEL}
system=Linux
distribution=Ubuntu 24.04 LTS
cores=4
memoryKiB=16777216
freeDiskKiB=31457280
packageManager=apt-get
git=-
cliManager=-
tmux=-
claude=-
codex=-
ANSWER
`)
        app = await launchAppWithWorkspaces([{ id: 'project', name: 'Project', path: box.home, sessions: [] }], {
            noTerminals: true, settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { HOME: box.home, CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: ssh }
        })
        const api = await controlApi(apiHome)
        const { page, userDataDir } = app
        const host = 'Linux'
        expect((await api('POST', '/v1/hosts', { name: host, target: 'linux-test' })).status).toBe(201)
        const stored = () => JSON.parse(readFileSync(join(userDataDir, 'config.json'), 'utf8')).remoteHosts
        const before = stored()
        const check = async () => {
            const rest = await api('POST', '/v1/hosts/Linux/check')
            const rpc = await api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_host', arguments: { host } } })
            expect(rest.status).toBe(200)
            expect(JSON.parse(rpc.json.result.content[0].text).check).toEqual({ ...rest.json.check, tookMs: expect.any(Number) })
            return rest.json.check
        }
        await page.locator('button[title^="Settings"]').first().click()
        await page.getByTestId('settings-category-remote-hosts').click()
        const result = page.getByTestId('remote-host-check-result')
        const run = async (connected: boolean, label: string) => {
            await page.getByTestId('remote-host-check').click()
            await expect(result).toHaveAttribute('data-connected', String(connected), { timeout: 30_000 })
            if (shots) for (const width of [1200, 900]) {
                await page.setViewportSize({ width, height: 850 })
                await result.evaluate(el => el.scrollIntoView({ block: 'center' }))
                await page.screenshot({ path: join(shots, `${process.env.T2054_LABEL ?? 'after'}-${label}-${width}.png`) })
            }
        }
        await run(true, 'linux')
        const linux = await check()
        await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: {
            writeText: async (text: string) => { document.body.dataset.copied = text }
        } }))
        writeFileSync(ssh, '#!/bin/sh\necho "ssh: Could not resolve hostname linux-test: Name or service not known" >&2\nexit 255\n')
        if (shots && process.env.T2054_LABEL === 'before') await run(false, 'dns')
        expect(linux.system).toEqual({ os: 'Linux', name: 'Ubuntu 24.04 LTS', cores: 4, memoryBytes: 16 * 1024 ** 3, freeDiskBytes: 30 * 1024 ** 3 })
        await expect(result.locator('[data-line="system"]')).toContainText('Ubuntu 24.04 LTS · 4 cores · 16 GB')
        await expect(result.locator('[data-line="free-disk"]')).toContainText('30 GB')
        for (const tool of ['git', 'tmux', 'claude', 'codex']) {
            const row = result.locator(`[data-line="${tool}"]`)
            await expect(row).toContainText(linux.installCommands[tool])
            await row.getByRole('button', { name: /Copy/ }).click()
            await expect(page.locator('body')).toHaveAttribute('data-copied', linux.installCommands[tool])
        }
        await run(false, 'dns')
        const failed = await check()
        expect(failed).toMatchObject({ connected: false, reason: 'unknown-host' })
        await expect(result).toContainText(failed.error)
        expect(stored()).toEqual(before)

        await page.keyboard.press('Escape')
        const opened = await api('POST', '/v1/sessions', { path: box.home, host, name: 'Linux shell', focus: true })
        const id = opened.json.session.id
        const bar = page.locator('[data-remote-connection-bar="failing"]')
        await expect(bar).toContainText(failed.error, { timeout: 15_000 })
        const remote = (await api('GET', `/v1/sessions/${id}`)).json.remote
        expect(remote).toMatchObject({ reason: failed.reason, error: failed.error, connection: 'failing' })
        const listed = await api('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_sessions', arguments: { scope: 'all' } } })
        expect(JSON.parse(listed.json.result.content[0].text)).toContainEqual(expect.objectContaining({ id, remote }))
        expect((await api('POST', `/v1/sessions/${id}/input`, { text: 'echo unreachable' })).status).toBe(409)
        await api('DELETE', `/v1/sessions/${id}`)
        expect(app.pageErrors).toEqual([])
    } finally {
        if (app) await closeApp(app)
        rmSync(box.root, { recursive: true, force: true })
    }
})

test('T2054 cancelling quit leaves the ssh probe running and quitting ends it', async () => {
    const quit = new QuitApp()
    const ssh = join(quit.dir, 'ssh')
    let peer: Socket | undefined
    const silent = createServer(socket => { peer = socket.on('error', () => {}) })
    try {
        await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve))
        const address = silent.address()
        if (!address || typeof address === 'string') throw new Error('Expected a loopback port')
        // Only the diagnostic reaches the silent listener. The launcher fails immediately.
        writeFileSync(ssh, `#!/bin/sh
[ "$*" = "-o BatchMode=yes silent-test true" ] || exit 255
echo $$ > "$0.pid"
exec /usr/bin/ssh -F /dev/null -o HostName=127.0.0.1 -o IdentityAgent=none -p ${address.port} "$@"
`, { mode: 0o700 })
        quit.use({ HOME: quit.dir, CLIMANAGER_TEST_SSH: ssh })
        await quit.launch([{ id: 'silent', name: 'Silent', remote: { host: 'silent-test' } }], false)
        await expect.poll(() => Boolean(peer), { timeout: 15_000 }).toBe(true)
        const pid = Number(readFileSync(ssh + '.pid', 'utf8'))
        await quit.ask('Cancel')
        expect(alive(pid)).toBe(true)
        await quit.quit('Terminate All & Quit')
        expect(quit.countSteps('will-quit')).toBe(1)
        await expect.poll(() => alive(pid)).toBe(false)
    } finally {
        peer?.destroy()
        silent.close()
        await quit.dispose()
    }
})
