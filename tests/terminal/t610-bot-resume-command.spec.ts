import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, closeApp, launchAppWithWorkspaces } from './helpers'
import { resumeBase } from '../../src/main/BotService'

/**
 * T610 — a bot's second session (B-2 case tests, 2026-12-17; bots PR 2). Found driving the bots with clim:
 *
 * 1. D3 — a bot whose bot.json command carries options (`claude --model haiku`) was resumed as `claude --resume <id>`:
 *    session.json keeps only the program, and the resume started from it. The resume keeps bot.json's options while
 *    bot.json still runs the program that holds the conversation.
 * 2. D1 — the second time a bot's session opened (its home already a workspace), the wake's note and the Autocron
 *    run's note carried «The folder was already registered, so folder and ephemeral were ignored.»
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const BOT = 'keeper'
const FOLDER_NOTE = 'The folder was already registered'

interface StoredSession { id: string; bot?: string; initialCommand?: string; cliSessionId?: string }
function sessionsIn(userDataDir: string): StoredSession[] {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
    return (config.workspaces ?? []).flatMap((w: { sessions?: StoredSession[] }) => w.sessions ?? [])
}

test.describe('T610 bot resume command', () => {
    test('resumeBase: bot.json while it runs the conversation\'s program; the recorded program when bot.json moved on', () => {
        expect(resumeBase('claude --model haiku', 'claude')).toBe('claude --model haiku')
        expect(resumeBase('claude --model haiku', undefined)).toBe('claude --model haiku')
        expect(resumeBase('codex --full-auto', 'claude')).toBe('claude')
        expect(resumeBase('/opt/bin/claude --model x', '/opt/bin/claude')).toBe('/opt/bin/claude --model x')
    })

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

    test('a resumed bot keeps bot.json\'s options, and a second opening carries no folder note', async () => {
        test.setTimeout(180_000)
        const home = tempDir('climanger-t610-home-')
        const person = tempDir('climanger-t610-person-')
        const claudeDir = tempDir('climanger-t610-claude-')
        const bin = tempDir('climanger-t610-bin-')
        const botHome = path.join(home, 'bots', BOT)
        const transcripts = path.join(claudeDir, 'projects', botHome.replace(/[^A-Za-z0-9]/g, '-'))
        fs.mkdirSync(transcripts, { recursive: true })
        const agent = path.join(bin, 'claude')
        fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(transcripts, 'seed.jsonl')} --copy-transcript --show-args --work-ms 300 "$@"\n`, { mode: 0o755 })

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T610WS', path: person, sessions: [{ id: 't610-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_CLAUDE_SYNC_MS: '1000' }
        })
        const c = ctx
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as { url: string; token: string }
        const api = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
            const res = await fetch(discovery.url + route, {
                method,
                headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't610' },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            const text = await res.text()
            return { status: res.status, json: text ? JSON.parse(text) : null }
        }
        const outputOf = async (sessionId: string): Promise<string> =>
            ((await api('GET', `/v1/sessions/${sessionId}/output?mode=tail&lines=200`)).json.lines ?? []).join('\n')

        expect((await api('POST', '/v1/bots', { name: BOT, command: `${agent} --model haiku` })).status).toBe(201)
        const first = await api('POST', `/v1/bots/${BOT}/wake`, { prompt: 'hello' })
        expect(first.json).toMatchObject({ status: 'opened', promptSent: true })
        const firstId = first.json.sessionId as string
        await expect.poll(() => outputOf(firstId), { timeout: 30_000 }).toContain('ARGS: --model haiku')
        await expect.poll(() => sessionsIn(c.userDataDir).find((s) => s.id === firstId)?.cliSessionId ?? '', { timeout: 40_000 }).not.toBe('')
        const conversationId = sessionsIn(c.userDataDir).find((s) => s.id === firstId)!.cliSessionId!
        expect((await api('DELETE', `/v1/sessions/${firstId}`)).status).toBe(200)

        // the second opening: resumed on bot.json's command, no folder note
        const again = await api('POST', `/v1/bots/${BOT}/wake`, { prompt: 'welcome back' })
        expect(again.status).toBe(200)
        expect(again.json).toMatchObject({ status: 'resumed', promptSent: true })
        expect(again.json.note ?? '').not.toContain(FOLDER_NOTE)
        const againId = again.json.sessionId as string
        expect(sessionsIn(c.userDataDir).find((s) => s.id === againId)?.initialCommand).toBe(`${agent} --model haiku --resume ${conversationId}`)
        await expect.poll(() => outputOf(againId), { timeout: 30_000 }).toContain(`ARGS: --model haiku --resume ${conversationId}`)
        await expect.poll(() => outputOf(againId), { timeout: 30_000 }).toContain('ANSWER[1]: welcome back')

        // an Autocron bot run that opens the session again: no folder note in the run either
        expect((await api('DELETE', `/v1/sessions/${againId}`)).status).toBe(200)
        const job = await api('POST', '/v1/crons', { name: 'T610 round', schedule: '0 8 * * 0', mode: 'bot', bot: BOT, prompt: 'round', runNow: true })
        expect(job.status).toBe(201)
        expect(job.json.run).toMatchObject({ status: 'started', note: 'resumed its last conversation' })
    })
})
