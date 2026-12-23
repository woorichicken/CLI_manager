import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, closeApp, launchAppWithWorkspaces, expectFakeAgents, fakeAgentShell } from './helpers'

/**
 * T896 — waking a bot whose agent has ended. Only the shell is left in its session, so a line typed there runs as a
 * command. The bot screen and the API say nothing was typed, the box keeps the line, and no marker file appears.
 *
 * Fails on the code before this change: the shell runs the line and the screen says «Woke asker (typed)».
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')

test('T896 a wake never types into the shell a bot left behind', async () => {
    test.setTimeout(110_000)
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t896-')))
    const dir = (name: string) => {
        fs.mkdirSync(path.join(root, name))
        return path.join(root, name)
    }
    const home = dir('home')
    const fake = fakeAgentShell(dir('fake'))
    const agent = path.join(dir('bin'), 'claude')
    fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --box --work-ms 200\n`, { mode: 0o755 })
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T896WS', path: dir('person'), sessions: [{ id: 't896-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: dir('user'), CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: dir('config'), ...fake.env }
        })
        const { page } = ctx
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as { url: string; token: string }
        const api = async (method: string, route: string, body?: unknown) => {
            const res = await fetch(discovery.url + route, {
                method,
                headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't896' },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            return { status: res.status, json: await res.json() as any }
        }
        await expectFakeAgents(api, 't896-person', fake.bin)
        expect((await api('POST', '/v1/bots', { name: 'asker', command: agent })).status).toBe(201)
        const first = await api('POST', '/v1/bots/asker/wake', { prompt: 'say hello' })
        expect(first).toMatchObject({ status: 200, json: { promptSent: true } })
        const session = `/v1/sessions/${first.json.sessionId}`
        const shown = async () => (((await api('GET', `${session}/output?mode=tail&lines=200`)).json.lines ?? []) as string[]).join('\n')
        await expect.poll(shown, { timeout: 15_000 }).toContain('ANSWER[1]')

        await api('POST', `${session}/input`, { keys: ['ctrl-c'] })
        const left = path.join(root, 'left')
        await expect.poll(async () => {
            await api('POST', `${session}/input`, { text: `touch ${left}`, force: true })
            return fs.existsSync(left)
        }, { timeout: 20_000, intervals: [1_000] }).toBe(true)

        const marker = path.join(root, 'marker')
        const line = `touch ${marker}`
        const row = page.locator('[data-sidebar-bots] [data-sidebar-bot="asker"] [data-sidebar-bot-row]')
        await row.click({ button: 'right' })
        await page.locator('[data-sidebar-bot-menu="asker"]').getByText('Bot settings…').click()
        const detail = page.locator('[data-bot-detail="asker"]')
        await detail.locator('[data-bot-wake-input]').fill(line)
        await detail.locator('[data-bot-wake-send]').click()
        await expect(detail.locator('[data-bot-detail-message]')).toContainText('Nothing was typed', { timeout: 40_000 })
        await expect(detail.locator('[data-bot-wake-input]')).toHaveValue(line)
        expect(await api('POST', '/v1/bots/asker/wake', { prompt: line })).toMatchObject({ status: 409, json: { error: { code: 'no_foreground', written: false } } })
        expect(await shown()).not.toContain(marker)
        expect(fs.existsSync(marker)).toBe(false)

        const starts = async () => (await shown()).split('agent-mock ready').length
        const before = await starts()
        await api('POST', `${session}/input`, { text: agent, force: true })
        await expect.poll(starts, { timeout: 15_000 }).toBeGreaterThan(before)
        expect(await api('POST', '/v1/bots/asker/wake', { prompt: 'back again' })).toMatchObject({ status: 200, json: { status: 'typed', promptSent: true } })
        await expect.poll(shown, { timeout: 15_000 }).toContain('back again')
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(root, { recursive: true, force: true })
    }
})
