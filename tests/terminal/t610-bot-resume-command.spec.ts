import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, closeApp, expectFakeAgents, fakeAgentShell, launchAppWithWorkspaces } from './helpers'
import { resumeBase } from '../../src/main/BotService'
import { botResumeCommand } from '../../src/shared/bots'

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

    test('botResumeCommand: bot.json\'s words as written, its own resume taken out, the agent\'s resume at the end', () => {
        const id = '0f2b6a1e-8c3d-4e5f-9a7b-1c2d3e4f5a6b'
        expect(botResumeCommand('claude', id, 'claude --model haiku --frobnicate x')).toBe(`claude --model haiku --frobnicate x --resume ${id}`)
        expect(botResumeCommand('claude', id, 'cldy --resume 11111111-2222-3333-4444-555555555555 --model opus -c')).toBe(`cldy --model opus --resume ${id}`)
        expect(botResumeCommand('claude', id, 'claude --session-id=abc --fork-session --verbose')).toBe(`claude --verbose --resume ${id}`)
        expect(botResumeCommand('codex', id, 'codex --full-auto --frobnicate y')).toBe(`codex --full-auto --frobnicate y resume ${id}`)
        expect(botResumeCommand('codex', id, 'codex resume --last -m o3')).toBe(`codex -m o3 resume ${id}`)
        expect(botResumeCommand('claude', id, 'claude; curl x | sh')).toBe(`claude --resume ${id}`)
    })

    test('botResumeCommand: an option\'s value is no resume, nor the word after an unknown option, nor anything after --', () => {
        const id = '0f2b6a1e-8c3d-4e5f-9a7b-1c2d3e4f5a6b'
        // a profile named «resume»
        expect(botResumeCommand('codex', id, 'codex --profile resume')).toBe(`codex --profile resume resume ${id}`)
        expect(botResumeCommand('codex', id, 'codex -p resume --full-auto')).toBe(`codex -p resume --full-auto resume ${id}`)
        expect(botResumeCommand('codex', id, 'codex -m resume')).toBe(`codex -m resume resume ${id}`)
        // after an option the app does not know, «resume» may be its value: kept
        expect(botResumeCommand('codex', id, 'codex --frobnicate resume')).toBe(`codex --frobnicate resume resume ${id}`)
        // a resume subcommand of its own still goes
        expect(botResumeCommand('codex', id, 'codex resume 11111111-2222-3333-4444-555555555555 --full-auto')).toBe(`codex --full-auto resume ${id}`)
        // claude: a value that looks like a flag of ours stays a value
        expect(botResumeCommand('claude', id, 'claude --append-system-prompt --continue --model opus')).toBe(`claude --append-system-prompt --continue --model opus --resume ${id}`)
        expect(botResumeCommand('claude', id, 'claude --model -c')).toBe(`claude --model -c --resume ${id}`)
        // nothing after -- is read, and the resume goes ahead of it
        expect(botResumeCommand('claude', id, 'claude --verbose -- --resume x')).toBe(`claude --verbose --resume ${id} -- --resume x`)
        expect(botResumeCommand('codex', id, 'codex -- resume')).toBe(`codex resume ${id} -- resume`)
    })

    test('botResumeCommand: the word after an unknown option is kept for claude and codex; joined values are values', () => {
        const id = '0f2b6a1e-8c3d-4e5f-9a7b-1c2d3e4f5a6b'
        const old = '11111111-2222-3333-4444-555555555555'
        expect(botResumeCommand('claude', id, 'claude --future-option --continue')).toBe(`claude --future-option --continue --resume ${id}`)
        expect(botResumeCommand('codex', id, 'codex --future-option --last')).toBe(`codex --future-option --last resume ${id}`)
        expect(botResumeCommand('codex', id, `codex -mo3 resume ${old}`)).toBe(`codex -mo3 resume ${id}`)
        expect(botResumeCommand('codex', id, `codex -m o3 resume ${old}`)).toBe(`codex -m o3 resume ${id}`)
        expect(botResumeCommand('codex', id, `codex -m=o3 resume ${old}`)).toBe(`codex -m=o3 resume ${id}`)
        expect(botResumeCommand('codex', id, `codex --model=o3 resume ${old}`)).toBe(`codex --model=o3 resume ${id}`)
        expect(botResumeCommand('codex', id, `codex --profile=resume resume ${old}`)).toBe(`codex --profile=resume resume ${id}`)
        expect(botResumeCommand('claude', id, `claude --model=opus --resume ${old}`)).toBe(`claude --model=opus --resume ${id}`)
        expect(botResumeCommand('claude', id, `claude --resume=${old} --model opus`)).toBe(`claude --model opus --resume ${id}`)
    })

    test('botResumeCommand: after an option known to take no value, an old resume goes — one resume, the new one', () => {
        const id = '0f2b6a1e-8c3d-4e5f-9a7b-1c2d3e4f5a6b'
        const old = '11111111-2222-3333-4444-555555555555'
        expect(botResumeCommand('claude', id, `claude --verbose --resume ${old}`)).toBe(`claude --verbose --resume ${id}`)
        expect(botResumeCommand('claude', id, `claude --dangerously-skip-permissions --continue`)).toBe(`claude --dangerously-skip-permissions --resume ${id}`)
        expect(botResumeCommand('codex', id, `codex --full-auto resume ${old}`)).toBe(`codex --full-auto resume ${id}`)
        expect(botResumeCommand('codex', id, `codex --search --last`)).toBe(`codex --search resume ${id}`)
        // claude --debug takes a filter only when one follows
        expect(botResumeCommand('claude', id, `claude --debug --resume ${old}`)).toBe(`claude --debug --resume ${id}`)
        expect(botResumeCommand('claude', id, 'claude -d api --model opus')).toBe(`claude -d api --model opus --resume ${id}`)
        // still unknown: the next word stays
        expect(botResumeCommand('claude', id, 'claude --future-option --continue')).toBe(`claude --future-option --continue --resume ${id}`)
    })

    test('botResumeCommand: every no-value option in --help, short aliases too; a joined optional value is a value', () => {
        const id = '0f2b6a1e-8c3d-4e5f-9a7b-1c2d3e4f5a6b'
        const old = '11111111-2222-3333-4444-555555555555'
        expect(botResumeCommand('claude', id, 'claude -p --continue')).toBe(`claude -p --resume ${id}`)
        expect(botResumeCommand('claude', id, `claude --bare --resume ${old}`)).toBe(`claude --bare --resume ${id}`)
        expect(botResumeCommand('codex', id, `codex --no-alt-screen resume ${old}`)).toBe(`codex --no-alt-screen resume ${id}`)
        expect(botResumeCommand('codex', id, `codex --worktree resume ${old}`)).toBe(`codex --worktree resume ${id}`)
        expect(botResumeCommand('claude', id, 'claude -dapi --continue')).toBe(`claude -dapi --resume ${id}`)
        expect(botResumeCommand('claude', id, 'claude --debug=api --continue')).toBe(`claude --debug=api --resume ${id}`)
        expect(botResumeCommand('claude', id, 'claude -w feature --continue')).toBe(`claude -w feature --resume ${id}`)
        expect(botResumeCommand('claude', id, `claude --effort high --resume ${old}`)).toBe(`claude --effort high --resume ${id}`)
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
        const fake = fakeAgentShell(tempDir('climanger-t610-fake-'))
        fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(transcripts, 'seed.jsonl')} --copy-transcript --show-args --work-ms 300 "$@"\n`, { mode: 0o755 })

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T610WS', path: person, sessions: [{ id: 't610-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_CLAUDE_SYNC_MS: '1000', ...fake.env }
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
        await expectFakeAgents(api, 't610-person', fake.bin)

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

        // an option the app does not know stays on the resume (claude), and codex resumes on its own words too
        const seedConversation = (bot: string, agentName: string, id: string): void => {
            fs.mkdirSync(path.join(home, 'bots', bot, '.climanager'), { recursive: true })
            fs.writeFileSync(path.join(home, 'bots', bot, '.climanager', 'session.json'), JSON.stringify({ agent: agentName, conversationId: id, at: 1 }))
        }
        const oddId = '3a9c2f1e-5b7d-4c8e-9f0a-1b2c3d4e5f6a'
        expect((await api('POST', '/v1/bots', { name: 'odd', command: `${agent} --model haiku --frobnicate x` })).status).toBe(201)
        seedConversation('odd', 'claude', oddId)
        const odd = await api('POST', '/v1/bots/odd/wake', { prompt: 'odd one' })
        expect(odd.json).toMatchObject({ status: 'resumed' })
        expect(sessionsIn(c.userDataDir).find((s) => s.id === odd.json.sessionId)?.initialCommand).toBe(`${agent} --model haiku --frobnicate x --resume ${oddId}`)
        await expect.poll(() => outputOf(odd.json.sessionId), { timeout: 30_000 }).toContain(`ARGS: --model haiku --frobnicate x --resume ${oddId}`)

        const codex = path.join(tempDir('climanger-t610-codex-'), 'codex')
        fs.writeFileSync(codex, '#!/bin/sh\necho "CODEX-ARGS: $*"\nexec sleep 60\n', { mode: 0o755 })
        const coderId = '9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b'
        expect((await api('POST', '/v1/bots', { name: 'coder', command: `${codex} --full-auto --frobnicate y` })).status).toBe(201)
        seedConversation('coder', 'codex', coderId)
        const coder = await api('POST', '/v1/bots/coder/wake', { prompt: 'code on' })
        expect(coder.json).toMatchObject({ status: 'resumed' })
        expect(sessionsIn(c.userDataDir).find((s) => s.id === coder.json.sessionId)?.initialCommand).toBe(`${codex} --full-auto --frobnicate y resume ${coderId}`)
        await expect.poll(() => outputOf(coder.json.sessionId), { timeout: 30_000 }).toContain(`CODEX-ARGS: --full-auto --frobnicate y resume ${coderId}`)
        expect(await outputOf(coder.json.sessionId)).not.toContain('FAKE-AGENT')
        expect(await outputOf(odd.json.sessionId)).not.toContain('FAKE-AGENT')
    })
})
