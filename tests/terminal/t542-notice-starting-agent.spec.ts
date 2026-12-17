import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, termText, waitForBufferText } from './helpers'

/**
 * T542 — agy and OpenCode sessions the app started with its command (the + menu's rows), before their conversation is
 * found (12-17 blind QA: «Skipped · shell session» until the first chat):
 *  · while the agent is still starting, the notice's row says pending · starting, not skipped
 *  · once its input is drawn the notice goes in once — OpenCode's too, its first Enter lost and pressed again
 *  · a plain shell session is still skipped and never typed into
 *
 * The agents are scripts/mock-cli/agy-mock.cjs and opencode-mock.cjs run as `agy` and `opencode` from a PATH with no
 * real ones; their launchers wait T542_START_MS before drawing, so the notice is posted while they start.
 */

const AGY_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agy-mock.cjs')
const OPENCODE_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/opencode-mock.cjs')
const START_MS = 8000
const NOTICE_LINE = /ANSWER\[\d+\]: \[Notice · until [^\]]+\]/g

let result: LaunchResult | null = null
let root: string | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = null
})

function sandbox() {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't542-'))
    const dirs = { home: path.join(root, 'home'), bin: path.join(root, 'bin'), project: path.join(root, 'project'), agy: path.join(root, 'agy-data'), xdg: path.join(root, 'xdg') }
    for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dirs.home, '.zshrc'), `export PATH=${JSON.stringify(dirs.bin)}:$PATH\n`)
    for (const [name, mock] of [['agy', AGY_MOCK], ['opencode', OPENCODE_MOCK]]) {
        const launcher = path.join(dirs.bin, name)
        fs.writeFileSync(launcher, `#!${process.execPath}\nsetTimeout(() => require(${JSON.stringify(mock)}), Number(process.env.T542_START_MS) || 0)\n`)
        fs.chmodSync(launcher, 0o755)
    }
    return dirs
}

const noticeLines = async (page: Page, id: string): Promise<string[]> => (await termText(page, id)).match(NOTICE_LINE) ?? []

test('T542 an agy or OpenCode the app started waits for its input, then gets the notice once; a shell is skipped', async () => {
    test.setTimeout(180_000)
    const box = sandbox()
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t542',
            name: 'T542 project',
            path: box.project,
            sessions: [
                { id: 'agy', name: 'T542 agy', initialCommand: 'agy' },
                { id: 'oc', name: 'T542 opencode', initialCommand: 'opencode' },
                { id: 'shell', name: 'T542 shell' }
            ]
        }],
        {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: {
                HOME: box.home,
                ZDOTDIR: box.home,
                PATH: `${box.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
                SHELL: '/bin/zsh',
                CLIMANAGER_HOME: path.join(root!, 'clim'),
                ANTIGRAVITY_APP_DATA_DIR: box.agy,
                AGY_MOCK_ID: '00000000-0000-4000-8000-0000000542a1',
                AGY_MOCK_WORK_MS: '300',
                XDG_DATA_HOME: box.xdg,
                OPENCODE_MOCK_ID: 'ses_t542mock0000000000000001',
                OPENCODE_MOCK_WORK_MS: '300',
                OPENCODE_MOCK_LOSE_ENTERS: '1',
                CLIMANAGER_AGY_SYNC_MS: '300',
                CLIMANAGER_TEST_NOTICE_TICK_MS: '400',
                T542_START_MS: String(START_MS)
            }
        }
    )
    const { page } = result

    const discoveryPath = path.join(root!, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
    const call = async (method: string, route: string, body?: unknown) => {
        const res = await fetch(`${discovery.url}${route}`, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't542' },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {})
        })
        return { status: res.status, json: await res.json().catch(() => null) }
    }

    // the start command is typed, the agents are not drawn yet
    await waitForBufferText(page, 'agy', 'agy', 20_000)
    await waitForBufferText(page, 'oc', 'opencode', 20_000)
    expect(await termText(page, 'agy')).not.toContain('Antigravity CLI (mock)')
    expect(await termText(page, 'oc')).not.toContain('OpenCode (mock)')

    const posted = await call('POST', '/v1/notices', { text: 'Work account', to: { all: true }, days: 1 }) // one composer row: opencode-mock draws a longer line past its border
    expect(posted.status).toBe(201)
    const noticeId: string = posted.json.notice.id
    const rowOf = async (id: string) => (await call('GET', `/v1/notices/${noticeId}`)).json.notice.sessions.find((r: { sessionId: string }) => r.sessionId === id)

    // still starting: waiting, with the reason — not a shell
    await expect.poll(async () => (await rowOf('agy'))?.reason, { timeout: 6000 }).toBe('starting')
    await expect.poll(async () => (await rowOf('oc'))?.reason, { timeout: 6000 }).toBe('starting')
    expect((await rowOf('agy')).state).toBe('pending')
    expect((await rowOf('oc')).state).toBe('pending')
    expect(await rowOf('shell')).toMatchObject({ state: 'skipped', reason: 'shell' })

    // the input is drawn: the notice goes in, once each
    await waitForBufferText(page, 'agy', 'Antigravity CLI (mock)', 20_000)
    await waitForBufferText(page, 'oc', 'OpenCode (mock)', 20_000)
    await waitForBufferText(page, 'agy', 'ANSWER[1]: [Notice · until', 20_000)
    await waitForBufferText(page, 'oc', 'ANSWER[1]: [Notice · until', 25_000)
    await expect.poll(async () => (await rowOf('agy'))?.state, { timeout: 10_000 }).toBe('sent')
    await expect.poll(async () => (await rowOf('oc'))?.state, { timeout: 10_000 }).toBe('sent')

    await page.waitForTimeout(2500)
    expect(await noticeLines(page, 'agy')).toHaveLength(1)
    expect(await noticeLines(page, 'oc')).toHaveLength(1)
    expect(await termText(page, 'shell')).not.toContain('[Notice')
    expect(await rowOf('shell')).toMatchObject({ state: 'skipped', reason: 'shell' })
})
