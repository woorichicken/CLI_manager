import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT } from './helpers'

const LEAD = 'a8550000-0000-4000-8000-000000000001'

test('T855 the terminal answering an agent\'s startup queries keeps its session closable; a key press does not', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t855-'))
    const ctx = await launchAppWithWorkspaces([{ id: 'ws-855', name: 'T855WS', sessions: [{ id: LEAD, name: 'lead' }] }], {
        env: { CLIMANAGER_HOME: home },
        settings: { controlApi: { enabled: true, port: 0 } }
    })
    try {
        const discovery = path.join(home, 'control-api.json')
        await expect.poll(() => fs.existsSync(discovery), { timeout: 30_000 }).toBe(true)
        const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf8'))
        const api = async (method: string, route: string, body?: unknown) => {
            const response = await fetch(`${url}/v1${route}`, {
                method,
                headers: { Authorization: `Bearer ${token}`, 'X-Caller-Session': LEAD, 'Content-Type': 'application/json' },
                body: body ? JSON.stringify(body) : undefined
            })
            return { status: response.status, body: await response.json() }
        }
        const openAnswered = async (name: string) => {
            const replies = path.join(home, `${name}.replies`)
            const opened = await api('POST', '/sessions', {
                path: REPO_ROOT, name, role: 'work',
                command: `node ${path.join(REPO_ROOT, 'tests/terminal/fixtures/query-tui.cjs')} ${replies}`
            })
            expect(opened.status).toBe(200)
            await expect.poll(() => fs.existsSync(replies) ? fs.readFileSync(replies, 'utf8') : '', { timeout: 30_000 })
                .toContain('\x1b[?1007;0$y')
            const route = `/sessions/${opened.body.session.id}`
            await expect.poll(async () => (await api('GET', route)).body.state, { timeout: 30_000 }).toBe('idle')
            return { id: opened.body.session.id as string, route, replies }
        }

        const untouched = await openAnswered('untouched')
        expect((await api('POST', `${untouched.route}/close-owned-work`, {})).status).toBe(200)

        const pressed = await openAnswered('pressed')
        await ctx.page.getByText('pressed', { exact: true }).first().click()
        await ctx.page.locator('.xterm-helper-textarea:visible').focus()
        await ctx.page.keyboard.press('ArrowUp')
        await expect.poll(() => fs.readFileSync(pressed.replies, 'utf8')).toContain('\x1b[A')
        await expect.poll(async () => (await api('GET', pressed.route)).body.state, { timeout: 30_000 }).toBe('idle')
        const refused = await api('POST', `${pressed.route}/close-owned-work`, {})
        expect(refused.status).toBe(409)
        expect(refused.body.error.code).toBe('unsafe_close')
    } finally {
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
