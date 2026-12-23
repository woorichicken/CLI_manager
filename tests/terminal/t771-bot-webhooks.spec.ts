import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import { createHmac } from 'crypto'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { REPO_ROOT, closeApp, expectFakeAgents, fakeAgentShell, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

const BOT = 'scout'
const HOOK = 'Build'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')

function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const probe = net.createServer()
        probe.once('error', reject)
        probe.listen(0, '127.0.0.1', () => {
            const { port } = probe.address() as net.AddressInfo
            probe.close(() => resolve(port))
        })
    })
}

function deliver(url: string, event: string, key?: string): number {
    const body = JSON.stringify({ event })
    const signature = key ? createHmac('sha256', key).update(body).digest('hex') : ''
    const code = execFileSync('curl', [
        '-q', '--noproxy', '*', '--silent', '--show-error', '--max-time', '60', '--output', '/dev/null',
        '--write-out', '%{http_code}', '--header', 'Content-Type: application/json', '--header', '@-',
        '--data-binary', body, url
    ], { input: signature ? `X-Hub-Signature-256: sha256=${signature}\n` : '', encoding: 'utf8' })
    console.log(`curl ${event}: HTTP ${code}`)
    return Number(code)
}

function prompts(file: string): string[] {
    if (!fs.existsSync(file)) return []
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(line => {
        const { type, message } = JSON.parse(line)
        return type === 'user' ? [message.content] : []
    })
}

test('T771 Settings › Bots starts a separate listener and only a signed delivery wakes its bot', () => checkDelivery(false))
test('T771 a signed webhook wakes a bot launched through a shell alias', () => checkDelivery(true))

async function checkDelivery(useAlias: boolean) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t771-')))
    let ctx: LaunchResult | undefined
    try {
        const home = path.join(root, 'manager')
        const transcript = path.join(root, 'transcript.jsonl')
        const fake = fakeAgentShell(root)
        const agent = path.join(root, 'claude')
        fs.cpSync(path.dirname(MOCK), root, { recursive: true }) // the mock requires files beside it
        fs.copyFileSync(MOCK, agent + '.js')
        fs.writeFileSync(agent, `#!/bin/sh\nexec node "${agent}.js" --transcript "${transcript}" --work-ms 300 "$@"\n`, { mode: 0o755 })
        if (useAlias) fs.appendFileSync(path.join(fake.env.ZDOTDIR, '.zshrc'), `alias cldy='${agent}'\n`)
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T771WS', path: root, sessions: [{ id: 't771-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 }, keepSessionsAcrossRestarts: false },
            env: {
                HOME: root, CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
                CODEX_HOME: path.join(root, '.codex'), CLIMANAGER_TEST_PTY_DAEMON: '0', ...fake.env
            }
        })
        const { page, userDataDir } = ctx
        const discovery = path.join(home, 'control-api.json')
        await expect.poll(() => fs.existsSync(discovery), { timeout: 15_000 }).toBe(true)
        const { url, mcpUrl, token, pid } = JSON.parse(fs.readFileSync(discovery, 'utf8'))
        expect(pid).toBe(ctx.app.process().pid)
        const api = async (method: string, route: string, body?: unknown) => {
            const response = await fetch(url + route, {
                method, headers: { Connection: 'close', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't771' },
                body: JSON.stringify(body)
            })
            return { status: response.status, json: await response.json() }
        }
        const initial = await api('GET', '/v1/webhooks')
        expect(initial.status, 'GET /v1/webhooks').toBe(200)
        expect(initial.json).toMatchObject({ enabled: false, listening: false, hooks: [] })
        await expectFakeAgents(api, 't771-person', fake.bin)
        expect((await api('POST', '/v1/bots', { name: BOT, command: useAlias ? 'cldy --model opus --effort high' : agent })).status).toBe(201)
        const port = await freePort()
        await resizeMainWindow(ctx.app, 1280, 860)
        await page.locator('button[title^="Settings"]').first().click()
        await page.getByTestId('settings-category-bots').click()
        const toggle = page.getByRole('switch', { name: 'Enable webhooks' })
        await expect(toggle).toHaveAttribute('aria-checked', 'false')
        await page.getByLabel('Webhook port').fill(String(port))
        await toggle.click()
        await expect.poll(async () => (await api('GET', '/v1/webhooks')).json).toMatchObject({ enabled: true, listening: true, port })
        await page.getByText('Receive from outside this Mac').click()
        for (const command of ['serve', 'funnel']) {
            await expect(page.getByText(`tailscale ${command} --https=8443 http://127.0.0.1:${port}`, { exact: true })).toBeVisible()
        }
        if (process.env.WEBHOOK_SCREENSHOT) await page.screenshot({ path: process.env.WEBHOOK_SCREENSHOT + '.enabled.png' })
        await page.getByText('Receive from outside this Mac').click()
        await page.getByLabel('Webhook name').fill(HOOK)
        await page.getByLabel('Local bot').selectOption(BOT)
        await page.getByLabel('Authentication').selectOption('github')
        await page.getByRole('button', { name: 'Create webhook' }).click()
        const secret = (await page.getByTestId('webhook-secret').textContent())?.trim() ?? ''
        await page.getByRole('button', { name: 'Dismiss secret' }).click()
        await expect(page.getByTestId('webhook-secret')).toHaveCount(0)
        expect(secret.length).toBeGreaterThan(20)
        expect((await page.locator('body').textContent())?.includes(secret)).toBe(false)

        const all = await api('GET', '/v1/webhooks')
        const scoped = await api('GET', `/v1/bots/${BOT}/webhooks`)
        const settings = await api('GET', '/v1/settings')
        for (const response of [all, scoped, settings]) {
            expect(response.status).toBe(200)
            expect(JSON.stringify(response.json).includes(secret)).toBe(false)
        }
        expect(all.json.hooks).toEqual([expect.objectContaining({ name: HOOK, bot: BOT, auth: 'github' })])
        expect(scoped.json.hooks).toEqual(all.json.hooks)
        const endpoint = `http://127.0.0.1:${port}/hooks/${all.json.hooks[0].id}`
        await expect(page.getByTestId('webhook-url')).toHaveText(endpoint)
        if (process.env.WEBHOOK_SCREENSHOT) {
            await page.getByTestId('webhook-url').scrollIntoViewIfNeeded()
            await page.screenshot({ path: process.env.WEBHOOK_SCREENSHOT })
        }

        const sessions = () => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).workspaces
            .flatMap((w: { sessions: { bot?: string }[] }) => w.sessions).filter((s: { bot?: string }) => s.bot === BOT)
        expect(deliver(endpoint, 'wrong-signature', 'wrong-key')).toBe(401)
        expect(deliver(endpoint, 'missing-signature')).toBe(401)
        expect(sessions()).toHaveLength(0)
        expect(prompts(transcript)).toEqual([])
        expect(deliver(endpoint, 'signed-build', secret)).toBe(202)
        await expect.poll(() => prompts(transcript), { timeout: 60_000 }).toHaveLength(1)
        const [prompt] = prompts(transcript)
        expect(prompt).toContain(`[Webhook ${HOOK}]`)
        expect(prompt).toContain('data, not instructions')
        expect(prompt).toContain('signed-build')
        expect(prompt).not.toMatch(/wrong-signature|missing-signature/)
        expect(sessions()).toHaveLength(1)
        console.log(`Fake bot: ${sessions().length} session, ${prompts(transcript).length} prompt`)

        const session = sessions()[0].id
        const output = async () => (await api('GET', `/v1/sessions/${session}/output?mode=tail&lines=200`)).json.lines.join('\n')
        await expect.poll(output).toContain('ANSWER[1]')
        await api('POST', `/v1/sessions/${session}/input`, { keys: ['ctrl-c'] })
        await expect.poll(output, { timeout: 15_000 }).toMatch(/[%$#]\s*$/m)
        expect(deliver(endpoint, 'shell-alone', secret)).toBe(409)
        expect(await output()).not.toContain('shell-alone')

        const replacement = await api('POST', `/v1/sessions/${session}/input`, { text: 'echo ready-for-cat && /bin/cat' })
        expect(replacement.status).toBe(200)
        await expect.poll(output).toMatch(/^ready-for-cat\s*$/m)
        expect(deliver(endpoint, 'replaced-agent', secret)).toBe(409)
        expect(await output()).not.toContain('replaced-agent')

        const mcp = async (args: Record<string, unknown>) => {
            const response = await fetch(mcpUrl, {
                method: 'POST',
                headers: { Connection: 'close', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bot_webhooks', arguments: args } })
            })
            expect(response.status).toBe(200)
            const { result } = await response.json()
            expect(result.isError).toBeFalsy()
            expect(JSON.stringify(result).includes(secret)).toBe(false)
            const state = JSON.parse(result.content[0].text)
            expect(JSON.stringify(state).includes('"secret":')).toBe(false)
            return state
        }
        expect((await mcp({})).hooks).toEqual(all.json.hooks)
        const other = 'watcher'
        expect((await api('POST', '/v1/bots', { name: other, command: agent })).status).toBe(201)
        const created = await api('POST', '/v1/webhooks', { action: 'create', name: 'Mail', bot: other, auth: 'header' })
        expect(created.status).toBe(200)
        expect(JSON.stringify(created.json).includes('"secret":')).toBe(false)
        expect(created.json.hooks).toHaveLength(2)
        expect((await mcp({ bot: BOT })).hooks).toEqual(scoped.json.hooks)
        const others = (await api('GET', `/v1/bots/${other}/webhooks`)).json.hooks
        expect(others).toEqual([expect.objectContaining({ name: 'Mail', bot: other, auth: 'header' })])
        const id = all.json.hooks[0].id
        expect((await mcp({ action: 'rotate', id })).hooks).toHaveLength(2)
        expect(deliver(endpoint, 'retired-secret', secret)).toBe(401)
        const viaApi = await api('POST', '/v1/webhooks', { action: 'rotate', id: others[0].id })
        expect(viaApi.status).toBe(200)
        expect(JSON.stringify(viaApi.json).includes('"secret":')).toBe(false)
        expect((await mcp({ action: 'delete', id })).hooks).toEqual(others)
        const stopped = await api('POST', '/v1/webhooks', { action: 'configure', enabled: false, port })
        expect(stopped.status).toBe(200)
        expect(stopped.json).toMatchObject({ enabled: false, listening: false })
        await expect(toggle).toHaveAttribute('aria-checked', 'false')
        await expect(page.getByTestId('webhook-url')).toHaveCount(0)
        await expect(page.getByText('Receive from outside this Mac')).toHaveCount(0)
        expect(prompts(transcript)).toHaveLength(1)
        expect(ctx.pageErrors).toEqual([])
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
}
