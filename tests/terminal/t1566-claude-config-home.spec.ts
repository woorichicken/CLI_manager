import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { claudeProjectSlug } from '../../src/main/TranscriptReader'
import { savedClaudeCommand } from '../../src/shared/agentCommand'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, writeToTerminal, type LaunchResult, type SeedSession } from './helpers'

/**
 * T1566 in the app — a Claude started with `cswap run 2 …` runs in a configuration folder of its own. Its Chat is there by
 * itself, the session goes on in that account after the app starts again, and it can be linked by hand while Claude runs.
 *
 * `cswap` and `claude` are scripts: the first does what agent-swap 0.1.0 does at its end (exec Claude with CLAUDE_CONFIG_DIR),
 * the second registers itself and keeps its conversation in that folder, as Claude Code does, and refuses to resume one
 * that is not there. `T1566_SHOTS=<dir>` keeps captures.
 */

const ID = '15661566-1111-4111-8111-000000000001'
const OTHER = '15661566-1111-4111-8111-000000000002'
const CLEARED = '15661566-1111-4111-8111-000000000003'
const LAUNCH = 'cswap run 2 --require-session -- --model opus --dangerously-skip-permissions'
const NEVER_MS = '600000'

function world() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1566-')))
    const dir = (name: string): string => { const made = path.join(root, name); fs.mkdirSync(made, { recursive: true }); return made }
    const [home, bin, project, own, manager] = ['home', 'bin', 'project', 'claude', 'manager'].map(dir)
    const account = dir('accounts/2-me_x.com')
    fs.writeFileSync(path.join(bin, 'claude'), `#!/usr/bin/env node
const fs = require('fs'), path = require('path')
const home = process.env.CLAUDE_CONFIG_DIR, given = process.argv.slice(2)
const resumed = given.includes('--resume') ? given[given.indexOf('--resume') + 1] : null
const id = resumed || '${ID}'
const file = path.join(home, 'projects', '${claudeProjectSlug(project)}', id + '.jsonl')
fs.appendFileSync('${root}/starts', path.basename(home) + ' ' + given.join(' ') + '\\n')
if (resumed && !fs.existsSync(file)) { console.log('No conversation found with session ID: ' + resumed); process.exit(1) }
fs.mkdirSync(path.dirname(file), { recursive: true })
fs.mkdirSync(path.join(home, 'sessions'), { recursive: true })
const entry = path.join(home, 'sessions', process.pid + '.json')
if (!fs.existsSync('${root}/unregistered')) fs.writeFileSync(entry, JSON.stringify({ pid: process.pid, sessionId: id, startedAt: Date.now(), kind: 'interactive', entrypoint: 'cli' }))
process.on('exit', () => fs.rmSync(entry, { force: true }))
for (const signal of ['SIGHUP', 'SIGTERM']) process.on(signal, () => process.exit(0))
process.argv = [process.argv[0], '${REPO_ROOT}/scripts/mock-cli/chat-mock.cjs', '--transcript', file, '--work-ms', '200', '--continue']
require(process.argv[1])
`, { mode: 0o755 })
    fs.writeFileSync(path.join(bin, 'cswap'), `#!/bin/sh
[ "$1" = run ] || exit 2
shift; n=$1
while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done
[ $# -gt 0 ] && shift
CLAUDE_CONFIG_DIR='${root}/accounts/'"$n"'-me_x.com' exec '${bin}/claude' "$@"
`, { mode: 0o755 })
    fs.writeFileSync(path.join(home, '.zshrc'), `export PATH='${bin}':"$PATH"\nPROMPT='T1566> '\nunset HISTFILE\n`)
    return {
        root, project, own, account, manager,
        /** Every start of the stand-in: its folder and what it was given. */
        starts: (): string[] => (fs.existsSync(path.join(root, 'starts')) ? fs.readFileSync(path.join(root, 'starts'), 'utf8').trim().split('\n') : []),
        env: { HOME: home, ZDOTDIR: home, CLAUDE_CONFIG_DIR: own, CODEX_HOME: path.join(root, 'codex'), CLIMANAGER_HOME: manager, CLIMANAGER_CLAUDE_SYNC_MS: '300' },
        transcript: (at: string, id: string, text: string): string => {
            const file = path.join(at, 'projects', claudeProjectSlug(project), `${id}.jsonl`)
            fs.mkdirSync(path.dirname(file), { recursive: true })
            fs.writeFileSync(file, JSON.stringify({ type: 'user', cwd: project, sessionId: id, timestamp: new Date().toISOString(), uuid: '15661566-2222-4222-8222-000000000001', parentUuid: null, message: { role: 'user', content: text } }) + '\n')
            return file
        }
    }
}

test.describe('T1566 a Claude on an account of its own', () => {
    let w: ReturnType<typeof world>
    let ctx: LaunchResult | null = null
    test.beforeEach(() => { w = world() })
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = null
        fs.rmSync(w.root, { recursive: true, force: true })
    })

    /** `kept`: the config.json of the run before. */
    const start = async (session: Partial<SeedSession>, env: Record<string, string> = {}, kept?: string): Promise<void> => {
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T1566WS', path: w.project, sessions: [{ id: 's', name: 'Account two', ...session }] }], {
            env: { ...w.env, ...env }, settings: { controlApi: { enabled: true, port: 0 } },
            beforeLaunch: async (dir) => { if (kept) fs.writeFileSync(path.join(dir, 'config.json'), kept) }
        })
        await ctx.page.locator('[data-session-item="s"]').click()
    }
    const config = (): { workspaces: Array<{ id: string; sessions: Array<Record<string, unknown>> }> } => JSON.parse(fs.readFileSync(path.join(ctx!.userDataDir, 'config.json'), 'utf8'))
    const saved = (): Record<string, unknown> => {
        const { cliSessionId, cliToolName, cliCommand, claudeConfigDir } = config().workspaces.find(({ id }) => id === 'ws')!.sessions[0]
        return { cliSessionId, cliToolName, cliCommand, claudeConfigDir }
    }
    const linked = (): Record<string, unknown> => ({ cliSessionId: ID, cliToolName: 'claude', cliCommand: LAUNCH, claudeConfigDir: w.account })
    const api = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
        const file = path.join(w.manager, 'control-api.json')
        await expect.poll(() => fs.existsSync(file), { timeout: 20_000 }).toBe(true)
        const { url, token } = JSON.parse(fs.readFileSync(file, 'utf8'))
        const response = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
        return { status: response.status, json: await response.json() }
    }
    /** The app again on what the first run saved; answers what Claude was started with. */
    const restart = async (): Promise<string> => {
        const kept = fs.readFileSync(path.join(ctx!.userDataDir, 'config.json'), 'utf8')
        const before = w.starts().length
        await closeApp(ctx!)
        ctx = null
        await start({}, {}, kept)
        await expect.poll(() => w.starts().length, { timeout: 30_000 }).toBeGreaterThan(before)
        return w.starts()[before]
    }

    test('shows its Chat by itself, and goes on in that account after a restart', async () => {
        await start({ initialCommand: LAUNCH })
        await expect.poll(saved, { timeout: 30_000 }).toEqual(linked())
        await ctx!.page.getByTestId('view-toggle-chat').click()
        await ctx!.page.locator('.chat-composer-input textarea:visible').fill('hello from the chat')
        await ctx!.page.keyboard.press('Enter')
        const chat = ctx!.page.locator('.chat-scroll:visible')
        await expect(chat).toContainText('Echo: hello from the chat', { timeout: 20_000 })
        if (process.env.T1566_SHOTS) await ctx!.page.screenshot({ path: path.join(process.env.T1566_SHOTS, 'chat.png') })
        const turns = await api('GET', '/v1/sessions/s/turns')
        expect(turns.json).toMatchObject({ agent: 'claude', conversationId: ID, truncated: false })
        expect(turns.json.total).toBe(2)

        expect(await restart()).toBe(`2-me_x.com --model opus --dangerously-skip-permissions --resume ${ID}`)
        expect(saved()).toEqual(linked())
        await ctx!.page.getByTestId('view-toggle-chat').click()
        await expect(ctx!.page.locator('.chat-scroll:visible')).toContainText('Echo: hello from the chat', { timeout: 20_000 })
    })

    test('typed by hand, and with only the setting in front, it is opened in the same folder again', async () => {
        // one nothing was said in is not opened again
        w.transcript(w.account, ID, 'said there')
        await start({})
        await writeToTerminal(ctx!.page, 's', `CLAUDE_CONFIG_DIR='${w.account}' claude --model opus\r`)
        await expect.poll(() => saved().claudeConfigDir, { timeout: 30_000 }).toBe(w.account)
        expect(await restart()).toBe(`2-me_x.com --resume ${ID}`)
    })

    test('held by two links in the usual folder, as before this was read: right with them and after they are gone', async () => {
        const file = w.transcript(w.account, ID, 'said before')
        const link = path.join(w.own, 'projects', claudeProjectSlug(w.project), `${ID}.jsonl`)
        fs.mkdirSync(path.dirname(link), { recursive: true })
        fs.symlinkSync(file, link)
        await start({ initialCommand: LAUNCH, cliSessionId: ID, cliToolName: 'claude', cliCommand: 'claude' })
        // which options it ran with was not kept: none that allow more are given
        await expect.poll(w.starts, { timeout: 30_000 }).toEqual([`2-me_x.com --resume ${ID}`])
        expect(saved()).toMatchObject({ cliSessionId: ID, claudeConfigDir: w.account })
        fs.rmSync(link)
        await ctx!.page.getByTestId('view-toggle-chat').click()
        await expect(ctx!.page.locator('.chat-scroll:visible')).toContainText('said before', { timeout: 20_000 })
        expect(await restart()).toBe(`2-me_x.com --resume ${ID}`)
        expect(saved()).toMatchObject({ cliSessionId: ID, claudeConfigDir: w.account })
    })

    test('is linked by hand while it runs; another conversation is not', async () => {
        w.transcript(w.account, OTHER, 'another one')
        w.transcript(w.account, ID, 'the running one')
        // the app does not find it by itself in this test
        await start({}, { CLIMANAGER_CLAUDE_SYNC_MS: NEVER_MS })
        await writeToTerminal(ctx!.page, 's', `cswap run 2 -- --resume ${ID}\r`)
        await expect.poll(w.starts, { timeout: 30_000 }).toEqual([`2-me_x.com --resume ${ID}`])
        const list = await api('GET', '/v1/sessions/s/conversations')
        expect(list.json).toMatchObject({ front: { kind: 'claude', runningId: ID }, current: null })
        expect(list.json.items.map((item: { id: string; running: boolean }) => [item.id, item.running])).toEqual([[ID, true], [OTHER, false]])
        expect(JSON.stringify(list.json), 'no account folder goes out').not.toContain('accounts')
        expect((await api('POST', '/v1/sessions/s/conversation', { agent: 'claude', id: OTHER, force: true })).json.error).toMatchObject({ code: 'agent_running' })
        expect(saved().cliSessionId).toBeUndefined()
        expect(await api('POST', '/v1/sessions/s/conversation', {})).toMatchObject({ status: 200, json: { status: 'connected', typed: false } })
        expect(saved()).toMatchObject({ cliSessionId: ID, claudeConfigDir: w.account })
        expect((await api('POST', '/v1/sessions/s/conversation', { agent: 'claude', id: ID })).status, 'and by its id').toBe(200)
        expect((await api('GET', '/v1/sessions/s/turns')).json).toMatchObject({ conversationId: ID })
    })

    test('is linked by hand with force when it does not say which conversation it is on', async () => {
        w.transcript(w.account, ID, 'the running one')
        fs.writeFileSync(path.join(w.root, 'unregistered'), '')
        await start({}, { CLIMANAGER_CLAUDE_SYNC_MS: NEVER_MS })
        await writeToTerminal(ctx!.page, 's', `cswap run 2 -- --resume ${ID}\r`)
        await expect.poll(w.starts, { timeout: 30_000 }).toEqual([`2-me_x.com --resume ${ID}`])
        expect((await api('POST', '/v1/sessions/s/conversation', {})).json.error).toMatchObject({ code: 'running_unknown' })
        expect((await api('POST', '/v1/sessions/s/conversation', { agent: 'claude', id: ID })).json.error).toMatchObject({ code: 'not_started_here' })
        expect((await api('POST', '/v1/sessions/s/conversation', { agent: 'claude', id: ID, force: true })).status).toBe(200)
        expect(saved()).toMatchObject({ cliSessionId: ID, claudeConfigDir: w.account })
    })

    /** Ends the Claude in the terminal, and starts it again with `words` from a script (the app does not see them) or typed. */
    const goOn = async (words: string, typed = false): Promise<() => string> => {
        const registry = path.join(w.account, 'sessions')
        const entry = (): string => path.join(registry, fs.readdirSync(registry)[0])
        fs.writeFileSync(path.join(w.root, 'bin', 'again'), `#!/bin/sh\nexec cswap run 2 -- ${words}\n`, { mode: 0o755 })
        for (const id of [ID, OTHER, CLEARED]) w.transcript(w.account, id, 'said there')
        const before = w.starts().length
        process.kill(Number(path.basename(entry(), '.json')), 'SIGTERM')
        await expect.poll(async () => (await api('GET', '/v1/sessions/s/conversations')).json.front?.kind, { timeout: 20_000 }).toBe('shell')
        if (typed) {
            await ctx!.page.locator('.xterm-helper-textarea').first().focus()
            await ctx!.page.keyboard.type(`cswap run 2 -- ${words}`, { delay: 5 })
            await ctx!.page.keyboard.press('Enter')
        } else await writeToTerminal(ctx!.page, 's', 'again\r')
        await expect.poll(() => w.starts().length, { timeout: 30_000 }).toBe(before + 1)
        await expect.poll(() => fs.readdirSync(registry).length).toBe(1)
        await passes()
        return entry
    }
    /** Long enough for the app to look a few times. */
    const passes = (): Promise<void> => ctx!.page.waitForTimeout(2500)

    for (const [how, id, again] of [
        ['found by itself', OTHER, `--resume ${OTHER}`], ['after /clear', OTHER, `--resume ${CLEARED}`], ['linked by hand', OTHER, `--resume ${OTHER}`],
        ['the same conversation, from a script', ID, `--resume ${ID}`], ['the same conversation, typed', ID, `--permission-mode plan --resume ${ID}`]
    ] as const) test(`one that ran in plan mode is not opened again with the questions off: ${how}`, async () => {
        await start({ initialCommand: LAUNCH })
        await expect.poll(saved, { timeout: 30_000 }).toEqual(linked())
        const entry = await goOn(`--permission-mode plan --resume ${id}`, how.endsWith('typed'))
        await expect.poll(() => saved().cliSessionId, { timeout: 30_000 }).toBe(id)
        if (how === 'linked by hand') expect((await api('POST', '/v1/sessions/s/conversation', {})).status).toBe(200)
        if (how === 'after /clear') {
            // as Claude does: the same process, another conversation
            fs.writeFileSync(entry(), JSON.stringify({ ...JSON.parse(fs.readFileSync(entry(), 'utf8')), sessionId: CLEARED }))
            await expect.poll(() => saved().cliSessionId, { timeout: 20_000 }).toBe(CLEARED)
        }
        expect(await restart()).toBe(`2-me_x.com ${again}`)
    })

    for (const [how, plan, again] of [['in plan mode', true, `--resume ${ID}`], ['with the first line’s options', false, `--model opus --dangerously-skip-permissions --resume ${ID}`]] as const) {
        test(`a Claude ${how} whose link was emptied while it runs is linked, and opened, as it ran`, async () => {
            await start({ initialCommand: LAUNCH })
            await expect.poll(saved, { timeout: 30_000 }).toEqual(linked())
            if (plan) await goOn(`--permission-mode plan --resume ${ID}`)
            else w.transcript(w.account, ID, 'said there')
            // the window does this when the screen reads as if the agent had ended
            expect(await ctx!.page.evaluate(() => window.api.clearSessionCliInfo('ws', 's'))).toBe(true)
            await expect.poll(() => saved().cliSessionId, { timeout: 30_000 }).toBe(ID)
            expect(saved().claudeConfigDir).toBe(w.account)
            expect(await restart()).toBe(`2-me_x.com ${again}`)
        })
    }

    for (const how of ['found by itself', 'linked by hand']) test(`one that runs with a quoted option is opened again: ${how}`, async () => {
        await start({ initialCommand: LAUNCH })
        await expect.poll(saved, { timeout: 30_000 }).toEqual(linked())
        await goOn(`--allowedTools 'Bash(git *)' --resume ${OTHER}`)
        if (how === 'linked by hand') expect((await api('POST', '/v1/sessions/s/conversation', {})).status).toBe(200)
        expect(await restart()).toBe(`2-me_x.com --resume ${OTHER}`)
    })

    test('an alias of the launcher keeps its options over two starts of the app', async () => {
        fs.appendFileSync(path.join(w.root, 'home', '.zshrc'), "alias c2='cswap run 2 --'\n")
        await start({ initialCommand: 'c2 --model opus' })
        await expect.poll(saved, { timeout: 30_000 }).toMatchObject({ cliSessionId: ID, cliCommand: 'c2 --model opus' })
        w.transcript(w.account, ID, 'said there')
        for (let run = 0; run < 2; run++) {
            expect(await restart()).toBe(`2-me_x.com --model opus --resume ${ID}`)
            await passes()
        }
        expect(saved().cliCommand).toBe('c2 --model opus')
    })

    test('a bot’s own options are not added to its conversation once it ran without them', async () => {
        await start({})
        expect((await api('POST', '/v1/bots', { name: 'keeper', command: 'cswap run 2 --require-session -- --dangerously-skip-permissions' })).status).toBeLessThan(300)
        const { sessionId } = (await api('POST', '/v1/bots/keeper/wake', { prompt: 'hello' })).json
        const kept = path.join(w.manager, 'bots', 'keeper', '.climanager', 'session.json')
        await expect.poll(() => fs.existsSync(kept) && JSON.parse(fs.readFileSync(kept, 'utf8')), { timeout: 30_000 }).toMatchObject({ conversationId: ID, claudeConfigDir: w.account })
        expect(JSON.parse(fs.readFileSync(kept, 'utf8'))).not.toHaveProperty('otherWords')
        const registry = path.join(w.account, 'sessions')
        process.kill(Number(fs.readdirSync(registry)[0].replace('.json', '')), 'SIGTERM')
        await expect.poll(async () => (await api('GET', `/v1/sessions/${sessionId}/conversations`)).json.front?.kind, { timeout: 20_000 }).toBe('shell')
        const file = path.join(w.account, 'projects', claudeProjectSlug(fs.realpathSync(path.join(w.manager, 'bots', 'keeper'))), `${ID}.jsonl`)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.copyFileSync(w.transcript(w.account, ID, 'said there'), file)
        await writeToTerminal(ctx!.page, sessionId, `cswap run 2 -- --permission-mode plan --resume ${ID}\r`)
        await expect.poll(() => fs.readdirSync(registry).length, { timeout: 20_000 }).toBe(1)
        await passes()
        expect((await api('DELETE', `/v1/sessions/${sessionId}`)).status).toBeLessThan(300)
        const before = w.starts().length
        await api('POST', '/v1/bots/keeper/open', {})
        await expect.poll(() => w.starts()[before], { timeout: 30_000 }).toBe(`2-me_x.com --resume ${ID}`)
    })

    test('a bot goes on in the account a person changed to in its terminal', async () => {
        await start({})
        expect((await api('POST', '/v1/bots', { name: 'keeper', command: 'claude --model haiku' })).status).toBeLessThan(300)
        // its conversation is kept once something was said
        const { sessionId } = (await api('POST', '/v1/bots/keeper/wake', { prompt: 'hello' })).json
        await expect.poll(w.starts, { timeout: 30_000 }).toEqual([expect.stringMatching(/^claude --model haiku( --session-id \S+)?$/)])
        const home = path.join(w.manager, 'bots', 'keeper')
        const pid = (): number => Number(fs.readdirSync(path.join(w.own, 'sessions'))[0]?.replace('.json', ''))
        await expect.poll(pid).toBeGreaterThan(0)
        process.kill(pid(), 'SIGTERM')
        await expect.poll(async () => (await api('GET', `/v1/sessions/${sessionId}/conversations`)).json.front?.kind, { timeout: 20_000 }).toBe('shell')
        const file = path.join(w.account, 'projects', claudeProjectSlug(fs.realpathSync(home)), `${OTHER}.jsonl`)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.copyFileSync(w.transcript(w.account, OTHER, 'said there'), file)
        await writeToTerminal(ctx!.page, sessionId, `cswap run 2 -- --resume ${OTHER}\r`)
        const kept = path.join(home, '.climanager', 'session.json')
        await expect.poll(() => fs.existsSync(kept) && JSON.parse(fs.readFileSync(kept, 'utf8')).conversationId, { timeout: 30_000 }).toBe(OTHER)
        expect((await api('DELETE', `/v1/sessions/${sessionId}`)).status).toBeLessThan(300)
        const before = w.starts().length
        const again = (await api('POST', '/v1/bots/keeper/open', {})).json
        expect(again.status).toBe('resumed')
        await expect.poll(() => w.starts()[before], { timeout: 30_000 }).toBe(`2-me_x.com --resume ${OTHER}`)
        const stored = config().workspaces.flatMap(({ sessions }) => sessions).find(({ id }) => id === again.sessionId)
        expect(stored).toMatchObject({ cliSessionId: OTHER, claudeConfigDir: w.account })
    })
})
