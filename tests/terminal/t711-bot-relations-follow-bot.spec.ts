import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, chooseSidebarView, closeApp, expectFakeAgents, fakeAgentShell, launchAppWithWorkspaces, resizeMainWindow } from './helpers'
import { claudeProjectSlug } from '../../src/main/TranscriptReader'

/**
 * T711 — a bot's relations follow the bot (decision 0027, 2026-12-20). The person related sessions under a bot's
 * session (on the MacBook, the june bot's contest session → 10 sessions); its session closed, the bot opened again under
 * a new id, and the sessions under it had all floated up as roots for good.
 *
 * A bot made over the Control API, behind its own `claude` that runs chat-mock; nothing of the person's is touched.
 * Three plain sessions related under the bot's session (the relation API, as a lead would) → its row's End session →
 * the children are roots while it sleeps → one of them closes → a press on the row opens a new session → the two left
 * hang under the new session again (config.json and the All sessions Tree), the closed one is not brought back.
 *
 * Fails on the code before this change: after the new session opens the children are still roots.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')

interface Discovery { url: string; token: string }

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery
    return async <T = any>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't711' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }
}

const readConfig = (userDataDir: string): any => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
const sessionsOf = (userDataDir: string): any[] => readConfig(userDataDir).workspaces.flatMap((w: any) => w.sessions)
const pairsOf = (userDataDir: string): string[] =>
    ((readConfig(userDataDir).sessionRelations ?? []) as any[]).filter((r) => !r.dismissed).map((r) => `${r.from}>${r.to}`).sort()

test.describe('T711 a bot\'s relations follow the bot', () => {
    let ctx: LaunchResult | undefined
    const tempDirs: string[] = []
    const tempDir = (prefix: string): string => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
        tempDirs.push(dir)
        return dir
    }

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('sessions under a bot\'s session come back under its next session after End session', async () => {
        test.setTimeout(240_000)
        const home = tempDir('climanger-t711-home-')
        const person = tempDir('climanger-t711-person-')
        const claudeDir = tempDir('climanger-t711-claude-')
        const bin = tempDir('climanger-t711-bin-')
        const fake = fakeAgentShell(tempDir('climanger-t711-fake-'))
        const projectDir = path.join(claudeDir, 'projects', claudeProjectSlug(path.join(home, 'bots', 'june')))
        fs.mkdirSync(projectDir, { recursive: true })
        const agent = path.join(bin, 'claude')
        fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(projectDir, 'seed.jsonl')} --copy-transcript --registry --show-args "$@"\n`, { mode: 0o755 })

        ctx = await launchAppWithWorkspaces([{
            id: 'ws-1', name: 'T711WS', path: person,
            sessions: [{ id: 't711-c1', name: 'Child one' }, { id: 't711-c2', name: 'Child two' }, { id: 't711-c3', name: 'Child three' }]
        }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, ...fake.env }
        })
        const c = ctx
        const { page } = c
        await resizeMainWindow(c.app, 1280, 900)
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        await expectFakeAgents(api, 't711-c1', fake.bin)

        expect((await api('POST', '/v1/bots', { name: 'june', command: agent })).status).toBe(201)
        const opened = await api('POST', '/v1/bots/june/open')
        expect(opened.status).toBe(200)
        const first = opened.json.sessionId as string
        for (const child of ['t711-c1', 't711-c2', 't711-c3']) {
            expect((await api('POST', `/v1/sessions/${first}/relations`, { child })).status).toBe(201)
        }
        expect(pairsOf(c.userDataDir)).toEqual([`${first}>t711-c1`, `${first}>t711-c2`, `${first}>t711-c3`])
        await chooseSidebarView(page, 'tree')
        const depthOf = (id: string) => page.locator(`[data-testid="session-tree-rows"] [data-session-item="${id}"]`)
        await expect(depthOf('t711-c1')).toHaveAttribute('data-tree-depth', '1', { timeout: 10_000 })

        // End session from the bot's row (the running agent asks first, as Delete does)
        await c.app.evaluate(({ dialog }) => {
            dialog.showMessageBox = (async (...args: unknown[]) => {
                const options = (args.length > 1 ? args[1] : args[0]) as { buttons?: string[] }
                const end = (options.buttons ?? []).findIndex((label) => /terminate|end this/i.test(label))
                return { response: end < 0 ? 0 : end, checkboxChecked: false }
            }) as unknown as typeof dialog.showMessageBox
        })
        const row = page.locator('[data-sidebar-bots] [data-sidebar-bot="june"]')
        await row.locator('[data-sidebar-bot-row]').click({ button: 'right' })
        await page.locator('[data-sidebar-bot-menu="june"] [data-sidebar-bot-end]').click()
        await expect(row).toHaveAttribute('data-state', 'asleep', { timeout: 15_000 })
        expect(sessionsOf(c.userDataDir).some((s) => s.id === first)).toBe(false)
        // asleep: the children are roots, kept for the bot
        expect(pairsOf(c.userDataDir)).toEqual([])
        expect(readConfig(c.userDataDir).botSessionRelations?.parked?.['bot:june']?.map((p: any) => p.to)).toEqual(['t711-c1', 't711-c2', 't711-c3'])
        await expect(depthOf('t711-c1')).toHaveCount(0, { timeout: 10_000 })
        await expect(page.locator('[data-session-item="t711-c1"]').first()).toBeVisible()

        // one child closes while the bot sleeps
        expect((await api('DELETE', '/v1/sessions/t711-c3')).status).toBe(200)

        // a press opens the bot's next session: the two left hang under it again
        await row.locator('[data-sidebar-bot-row]').click()
        await expect(row).toHaveAttribute('data-state', 'awake', { timeout: 30_000 })
        const second = sessionsOf(c.userDataDir).find((s) => s.bot === 'june')?.id as string
        expect(second).toBeTruthy()
        expect(second).not.toBe(first)
        await expect.poll(() => pairsOf(c.userDataDir), { timeout: 10_000 }).toEqual([`${second}>t711-c1`, `${second}>t711-c2`])
        expect(readConfig(c.userDataDir).botSessionRelations?.parked?.['bot:june']).toBeUndefined()
        await expect(depthOf('t711-c1')).toHaveAttribute('data-tree-depth', '1', { timeout: 10_000 })
        await expect(depthOf('t711-c2')).toHaveAttribute('data-tree-depth', '1')
        expect(c.pageErrors).toEqual([])
    })
})
