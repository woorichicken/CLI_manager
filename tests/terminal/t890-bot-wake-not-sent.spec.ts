import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, closeApp, launchAppWithWorkspaces, expectFakeAgents, fakeAgentShell } from './helpers'

/**
 * T890 — Wake… on the bot screen when the line never goes. The bot's `claude` starts on a folder-trust question, so the
 * app opens its session but sends nothing. The screen says it is unconfirmed and keeps what the person wrote.
 *
 * Fails on the code before this change: the note reads as a success and the box is emptied.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')

test.describe('T890 wake that sent nothing', () => {
    let ctx: LaunchResult | undefined
    const tempDirs: string[] = []
    const tempDir = (prefix: string) => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
        tempDirs.push(dir)
        return dir
    }

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('the bot screen reports the line as not sent and keeps it', async () => {
        test.setTimeout(150_000)
        const home = tempDir('climanger-t890-home-')
        const person = tempDir('climanger-t890-person-')
        const bin = tempDir('climanger-t890-bin-')
        const fake = fakeAgentShell(tempDir('climanger-t890-fake-'))
        const agent = path.join(bin, 'claude')
        fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --claude-trust "$@"\n`, { mode: 0o755 })

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T890WS', path: person, sessions: [{ id: 't890-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: tempDir('climanger-t890-claude-'), ...fake.env }
        })
        const { page } = ctx
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as { url: string; token: string }
        const api = async (method: string, route: string, body?: unknown) => {
            const res = await fetch(discovery.url + route, {
                method,
                headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't890' },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            return { status: res.status, json: await res.json() as any }
        }
        await expectFakeAgents(api, 't890-person', fake.bin)
        expect((await api('POST', '/v1/bots', { name: 'asker', command: agent })).status).toBe(201)

        const row = page.locator('[data-sidebar-bots] [data-sidebar-bot="asker"] [data-sidebar-bot-row]')
        await expect(row).toBeVisible({ timeout: 15_000 })
        await row.click({ button: 'right' })
        await page.locator('[data-sidebar-bot-menu="asker"]').getByText('Bot settings…').click()
        const detail = page.locator('[data-bot-detail="asker"]')
        await detail.locator('[data-bot-wake-input]').fill('say hello')
        await detail.locator('[data-bot-wake-send]').click()
        await expect(detail.locator('[data-bot-detail-message]')).toContainText('not confirmed the line went in — look there before sending it again', { timeout: 90_000 })
        await expect(detail.locator('[data-bot-wake-input]')).toHaveValue('say hello')
    })
})
