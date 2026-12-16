import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult, REPO_ROOT, SeedSession } from './helpers'

/**
 * T431 — after a restart, restored agent sessions start a few at a time (backlog «세션 복원»: 35–65 `--resume`
 * at once loaded the Mac to 362 and MCP servers timed out). Nine saved Claude sessions run the mock agent,
 * which writes its start time and takes READY_MS before it draws its input box — so a second batch can only
 * start after the first one is up. The session on screen is never held back. A renderer reload while the rest
 * still wait: the new views attach with `existed: true` and never ask, so main types the waiting ones itself —
 * each of the nine starts exactly once.
 */
const AGENTS = 9
const READY_MS = 2_500
const FIRST_WINDOW_MS = 1_000
const MAX_IN_FIRST_WINDOW = 5

const uuid = (n: number): string => `43100000-0000-4000-8000-${String(n).padStart(12, '0')}`

function seedTranscripts(ids: string[]): string {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t431-claude-'))
    const projectDir = path.join(configDir, 'projects', 'seeded-project')
    fs.mkdirSync(projectDir, { recursive: true })
    for (const id of ids) fs.writeFileSync(path.join(projectDir, `${id}.jsonl`), '{"type":"seed"}\n')
    return configDir
}

function readStarts(file: string): Array<{ at: number; conversation: string }> {
    if (!fs.existsSync(file)) return []
    return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => {
        const [at, conversation] = line.split(' ')
        return { at: Number(at), conversation }
    })
}

test.describe('T431 restored agents start in batches', () => {
    let ctx: LaunchResult | undefined
    const temps: string[] = []

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('nine restored agents: four at a time, the shown one first, a reload mid-line still starts each once', async () => {
        test.setTimeout(150_000)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t431-'))
        temps.push(dir)
        const startLog = path.join(dir, 'starts.log')
        const conversations = Array.from({ length: AGENTS }, (_, i) => uuid(i + 1))
        temps.push(seedTranscripts(conversations))
        const claudeConfigDir = temps[temps.length - 1]
        const mock = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box --ready-ms ${READY_MS} --start-log ${startLog}`

        const sessions: SeedSession[] = conversations.map((conversation, i) => ({
            id: `r${i + 1}`, name: `T431R${i + 1}`, initialCommand: mock, cliSessionId: conversation, cliToolName: 'claude', cliCommand: mock
        }))
        // a plain shell session: nothing to resume, never in the line
        sessions.push({ id: 'shell', name: 'T431SHELL' })
        const shown = 'r9'

        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T431WS', path: dir, sessions }], {
            env: { CLAUDE_CONFIG_DIR: claudeConfigDir },
            config: { sessionTabs: { ids: [shown], activeId: shown, previewIds: [] } }
        })

        await expect.poll(() => readStarts(startLog).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(4)
        expect(readStarts(startLog).length, 'some still wait when the window reloads').toBeLessThan(AGENTS)
        await ctx.page.reload()
        await ctx.page.waitForFunction(() => {
            const dbg = (window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug
            return Boolean(dbg && dbg.ids().length >= 10)
        }, undefined, { timeout: 30_000 })

        await expect.poll(() => readStarts(startLog).length, { timeout: 90_000 }).toBe(AGENTS)
        const starts = readStarts(startLog).sort((a, b) => a.at - b.at)
        const first = starts[0].at
        const inFirstWindow = starts.filter((start) => start.at - first < FIRST_WINDOW_MS)
        console.log(`[T431] start offsets ms: ${starts.map((start) => start.at - first).join(', ')}`)

        expect(new Set(starts.map((start) => start.conversation))).toEqual(new Set(conversations))
        expect(inFirstWindow.length, 'agents started within the first second').toBeLessThanOrEqual(MAX_IN_FIRST_WINDOW)
        expect(starts[starts.length - 1].at - first, 'the last one waited for an earlier batch').toBeGreaterThanOrEqual(READY_MS)
        expect(inFirstWindow.map((start) => start.conversation), 'the session on screen is in the first batch').toContain(uuid(9))

        await ctx.page.waitForTimeout(3_000)
        expect(readStarts(startLog).length, 'no resume typed twice').toBe(AGENTS)
    })

    test('typing into a session still in the line: 409 restoring, and it starts now', async () => {
        test.setTimeout(120_000)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t431-api-'))
        temps.push(dir)
        const startLog = path.join(dir, 'starts.log')
        const climanagerHome = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t431-home-'))
        temps.push(climanagerHome)
        const conversations = [uuid(101), uuid(102), uuid(103)]
        const claudeConfigDir = seedTranscripts(conversations)
        temps.push(claudeConfigDir)
        // never draws its box: the one starting keeps its place for the whole test
        const mock = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box --ready-ms 600000 --start-log ${startLog}`
        const sessions: SeedSession[] = conversations.map((conversation, i) => ({
            id: `q${i + 1}`, name: `T431Q${i + 1}`, initialCommand: mock, cliSessionId: conversation, cliToolName: 'claude', cliCommand: mock
        }))
        sessions.unshift({ id: 'shell', name: 'T431SHELL' })

        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T431API', path: dir, sessions }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLAUDE_CONFIG_DIR: claudeConfigDir, CLIMANAGER_HOME: climanagerHome, CLIMANAGER_TEST_RESTORE_TIMING: '1,600000' },
            config: { sessionTabs: { ids: ['shell'], activeId: 'shell', previewIds: [] } }
        })
        const discoveryPath = path.join(climanagerHome, 'control-api.json')
        await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
        const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf-8')) as { url: string; token: string }
        const input = async (id: string): Promise<{ status: number; code?: string }> => {
            const res = await fetch(`${discovery.url}/v1/sessions/${id}/input`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't431' },
                body: JSON.stringify({ text: 'hello' })
            })
            const json = await res.json().catch(() => ({})) as { error?: { code?: string }; code?: string }
            return { status: res.status, code: json.error?.code ?? json.code }
        }

        await expect.poll(() => readStarts(startLog).length, { timeout: 30_000 }).toBe(1)
        await ctx.page.waitForTimeout(2_000)
        expect(readStarts(startLog).length, 'one place: the other two wait').toBe(1)
        const waitingId = readStarts(startLog)[0].conversation === uuid(103) ? 'q2' : 'q3'
        const waitingConversation = waitingId === 'q2' ? uuid(102) : uuid(103)

        expect(await input(waitingId)).toEqual({ status: 409, code: 'restoring' })
        await expect.poll(() => readStarts(startLog).map((start) => start.conversation), { timeout: 15_000 }).toContain(waitingConversation)
        expect(readStarts(startLog).length, 'only the one typed into was let go').toBe(2)
    })
})

