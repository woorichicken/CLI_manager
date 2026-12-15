import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createHash, randomBytes } from 'crypto'
import { REMOTE_CLAUDE_TOKEN_DIR, shQuote } from '../../src/shared/remoteSession'
import { launchAppWithWorkspaces, closeApp, type LaunchResult } from './helpers'

/**
 * T483 — «Claude account on this Mac» (Settings › Agents, decision 0021 amended 2026-12-15). A fake HOME holds
 * `token-work`; after the person picks «work» and saves, a new local session's login shell has
 * CLAUDE_CODE_OAUTH_TOKEN with the file's hash, the session opened before has none, the Control API reads and changes
 * the same name, and the value is in no file of the app, no API answer and no screen. Once with the terminal daemon on.
 * `T483_SHOTS=<dir>` + `T483_LABEL` keep the Settings row.
 */

const SHOTS = process.env.T483_SHOTS
const LABEL = process.env.T483_LABEL ?? 'after'

const fakeToken = (): string => ['sk', 'ant', 'oat01', 'T483', randomBytes(16).toString('hex')].join('-')
const sha = (value: string): string => createHash('sha256').update(value).digest('hex')
const UNSET_HASH = sha('unset')

type Api = <T = any>(method: string, route: string, body?: unknown) => Promise<{ status: number; json: T; text: string }>

async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't483' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null, text }
    }
}

function filesUnder(dir: string): string[] {
    if (!fs.existsSync(dir)) return []
    return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((d) => d.isFile())
        .map((d) => path.join(d.parentPath ?? (d as unknown as { path: string }).path, d.name))
}

test.describe('T483 Claude account on this Mac', () => {
    let app: LaunchResult | null = null
    const temps: string[] = []
    const savedToken = process.env.CLAUDE_CODE_OAUTH_TOKEN
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }

    test.beforeEach(() => {
        // the app inherits this process's environment: a developer's own token would make «no variable» checks lie
        delete process.env.CLAUDE_CODE_OAUTH_TOKEN
    })

    test.afterEach(async () => {
        const pidFile = app ? path.join(app.userDataDir, 'pty-daemon', 'daemon.pid') : ''
        const daemonPid = pidFile && fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]) : 0
        if (app) await closeApp(app).catch(() => undefined)
        app = null
        if (daemonPid) {
            try {
                process.kill(daemonPid, 'SIGKILL')
            } catch { /* gone */ }
        }
        if (savedToken !== undefined) process.env.CLAUDE_CODE_OAUTH_TOKEN = savedToken
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    })

    function putTokens(home: string): Record<string, string> {
        const tokens = { work: fakeToken() }
        const dir = path.join(home, REMOTE_CLAUDE_TOKEN_DIR)
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        for (const [name, value] of Object.entries(tokens)) fs.writeFileSync(path.join(dir, `token-${name}`), `${value}\n`, { mode: 0o600 })
        return tokens
    }

    /** What the session's shell sees: the variable's hash, its own argv and parent, written by the shell to files. */
    async function probe(call: Api, home: string, id: string, tag: string): Promise<{ hash: string; argv: string; ppid: number; screen: string }> {
        const base = path.join(home, `probe-${tag}`)
        const text = `printf '%s' "\${CLAUDE_CODE_OAUTH_TOKEN-unset}" | shasum -a 256 | cut -c1-64 > ${shQuote(base + '.hash')}; ps -o args= -p $$ > ${shQuote(base + '.argv')}; ps -o ppid= -p $$ > ${shQuote(base + '.ppid')}; echo T483-${tag}-$((6*7))`
        const typed = await call('POST', `/v1/sessions/${id}/input`, { text, submit: true })
        expect(typed.status, typed.text).toBe(200)
        const tail = async (): Promise<string> => (await call('GET', `/v1/sessions/${id}/output?mode=tail`)).json?.lines?.join('\n') ?? ''
        await expect.poll(tail, { timeout: 20_000 }).toContain(`T483-${tag}-42`)
        return {
            hash: fs.readFileSync(base + '.hash', 'utf8').trim(),
            argv: fs.readFileSync(base + '.argv', 'utf8').trim(),
            ppid: Number(fs.readFileSync(base + '.ppid', 'utf8').trim()),
            screen: await tail()
        }
    }

    async function openSession(call: Api, name: string): Promise<string> {
        const opened = await call('POST', '/v1/sessions', { workspaceId: 'ws-483', name })
        expect(opened.status, opened.text).toBe(200)
        return opened.json.session.id as string
    }

    test('Settings picks «work»: new sessions get the token, the one opened before does not; the API reads and changes it', async () => {
        test.setTimeout(240_000)
        const home = temp('climanager-t483-home-')
        const api = temp('climanager-t483-api-')
        const tokens = putTokens(home)
        app = await launchAppWithWorkspaces([{ id: 'ws-483', name: 'T483', sessions: [{ id: 'before-483', name: 'Before' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: home, CLIMANAGER_HOME: api }
        })
        const { page, userDataDir } = app
        const call = await controlApi(api)
        const answers: string[] = []
        const screens: string[] = []

        // the session already open keeps what it started with (nothing)
        const before = await probe(call, home, 'before-483', 'before')
        expect(before.hash).toBe(UNSET_HASH)
        screens.push(before.screen)

        await page.setViewportSize({ width: 1280, height: 900 }).catch(() => undefined)
        await page.locator('button[title^="Settings"]').first().click()
        await page.locator('.w-\\[800px\\]').getByTestId('settings-category-agents').click()
        const row = page.getByTestId('local-claude-account-setting')
        await row.scrollIntoViewIfNeeded()
        await expect(page.getByTestId('local-claude-account-mode')).toHaveValue('none')
        await page.getByTestId('local-claude-account-mode').selectOption('fixed')
        await page.getByTestId('local-claude-account-name').fill('work')
        await page.getByTestId('local-claude-account-save').click()
        await expect.poll(() => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).localClaudeAccount).toEqual({ mode: 'fixed', name: 'work' })
        await expect(page.getByTestId('local-claude-account-status')).toContainText('token-work')
        await expect(page.getByTestId('local-claude-account-status')).toHaveAttribute('data-found', 'true')
        if (SHOTS) {
            fs.mkdirSync(SHOTS, { recursive: true })
            await row.screenshot({ path: path.join(SHOTS, `t483-${LABEL}-settings.png`) })
        }
        screens.push(await page.locator('body').innerText())
        await page.keyboard.press('Escape')

        // a new session: the login shell itself (same pid after exec) holds the token
        const afterId = await openSession(call, 'After UI')
        const after = await probe(call, home, afterId, 'after')
        expect(after.hash).toBe(sha(tokens.work))
        expect(after.argv).toMatch(/--login$/)
        expect(after.argv).not.toContain('/bin/sh -c')
        screens.push(after.screen)
        // and the one opened before still has none
        expect((await probe(call, home, 'before-483', 'before2')).hash).toBe(UNSET_HASH)

        // the Control API reads the same name, and changes it
        const read = await call('GET', '/v1/claude-account')
        answers.push(read.text)
        expect(read.status).toBe(200)
        expect(read.json).toEqual({ mode: 'fixed', name: 'work', tokenFile: '~/.config/climanager-tokens/token-work', tokenFileFound: true })
        const off = await call('POST', '/v1/claude-account', { mode: 'none' })
        answers.push(off.text)
        expect(off.json).toEqual({ mode: 'none' })
        const noneId = await openSession(call, 'After none')
        expect((await probe(call, home, noneId, 'none')).hash).toBe(UNSET_HASH)

        const bad = await call('POST', '/v1/claude-account', { mode: 'fixed', name: 'x;rm' })
        expect(bad.status).toBe(400)
        expect(bad.json.error.code).toBe('bad_account')
        expect(JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).localClaudeAccount).toBeUndefined()

        const missing = await call('POST', '/v1/claude-account', { mode: 'fixed', name: 'play' })
        answers.push(missing.text)
        expect(missing.json).toMatchObject({ mode: 'fixed', name: 'play', tokenFileFound: false })
        const missingId = await openSession(call, 'After missing')
        // the shell prints the line before its prompt; typing first would wrap it after the command at the screen's width
        const missingLine = `[CLI Manager] Claude account: no ~/${REMOTE_CLAUDE_TOKEN_DIR}/token-play on this Mac — this session has none.`
        const joined = async (): Promise<string> => ((await call('GET', `/v1/sessions/${missingId}/output?mode=tail`)).json?.lines ?? []).join('')
        await expect.poll(joined, { timeout: 20_000 }).toContain(missingLine)
        const noFile = await probe(call, home, missingId, 'missing')
        expect(noFile.hash).toBe(UNSET_HASH)

        const back = await call('POST', '/v1/claude-account', { mode: 'fixed', name: 'work' })
        answers.push(back.text)
        const apiId = await openSession(call, 'After API')
        const viaApi = await probe(call, home, apiId, 'api')
        expect(viaApi.hash).toBe(sha(tokens.work))
        screens.push(viaApi.screen)
        // Settings follows an API change without reopening the app
        await page.locator('button[title^="Settings"]').first().click()
        await page.locator('.w-\\[800px\\]').getByTestId('settings-category-agents').click()
        await expect(page.getByTestId('local-claude-account-name')).toHaveValue('work')
        await call('POST', '/v1/claude-account', { mode: 'none' })
        await expect(page.getByTestId('local-claude-account-mode')).toHaveValue('none')
        screens.push(await page.locator('body').innerText())
        answers.push((await call('POST', '/v1/claude-account', { mode: 'fixed', name: 'work' })).text)
        await expect(page.getByTestId('local-claude-account-name')).toHaveValue('work')

        // control: the name is in the app's config; the value is in no file, answer or screen
        const files = [...filesUnder(userDataDir), ...filesUnder(api)]
        expect(files.some((f) => fs.readFileSync(f, 'latin1').includes('"localClaudeAccount"'))).toBe(true)
        for (const file of files) expect(fs.readFileSync(file, 'latin1').includes(tokens.work), file).toBe(false)
        for (const answer of answers) expect(answer).not.toContain(tokens.work)
        for (const screen of screens) expect(screen).not.toContain(tokens.work)
    })

    test('with the terminal daemon on, a new session in the daemon gets the token too', async () => {
        test.setTimeout(180_000)
        const home = temp('climanager-t483-dhome-')
        const api = temp('climanager-t483-dapi-')
        const tokens = putTokens(home)
        app = await launchAppWithWorkspaces([{ id: 'ws-483', name: 'T483', sessions: [{ id: 'home-483', name: 'Home' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: home, CLIMANAGER_HOME: api, CLIMANAGER_TEST_PTY_DAEMON: '1' },
            config: { localClaudeAccount: { mode: 'fixed', name: 'work' } }
        })
        const call = await controlApi(api)
        const id = await openSession(call, 'Daemon')
        const seen = await probe(call, home, id, 'daemon')
        expect(seen.hash).toBe(sha(tokens.work))
        expect(seen.argv).toMatch(/--login$/)
        const pidFile = path.join(app.userDataDir, 'pty-daemon', 'daemon.pid')
        expect(fs.existsSync(pidFile)).toBe(true)
        expect(seen.ppid).toBe(Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]))
        for (const file of [...filesUnder(app.userDataDir), ...filesUnder(api)]) expect(fs.readFileSync(file, 'latin1').includes(tokens.work), file).toBe(false)
        expect(seen.screen).not.toContain(tokens.work)
    })
})
