import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, termText, writeToTerminal, waitForBufferText, REPO_ROOT, type LaunchResult } from './helpers'

/**
 * T305 — an Enter lost on a Codex session is pressed again. A send types its text, waits, presses Enter, then checks
 * that the text left the input and presses Enter again if not. That check read only Claude Code's box and
 * OpenCode's composer, so on Codex a lost Enter left the message in `›` while the send answered 200 — a gap found
 * while tracing the v1.45 release run's T160 failure (that failure itself was the test's race, fixed in T160).
 * chat-mock `--drop-enters 1` loses the first Enter on a typed message.
 */
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const OPENCODE_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/opencode-mock.cjs')
let ctx: LaunchResult | undefined
const temps: string[] = []

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

test('T305 a send whose Enter was lost reaches Codex (and Claude) once', async () => {
    test.setTimeout(120_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t305-'))
    temps.push(home)
    ctx = await launchAppWithWorkspaces(
        [
            {
                id: 'ws-t305',
                name: 'T305',
                path: home,
                sessions: [
                    { id: 't305-codex', name: 'codex', cliToolName: 'codex' },
                    { id: 't305-claude', name: 'claude', cliToolName: 'claude' }
                ]
            }
        ],
        { settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: path.join(home, 'climanager') } }
    )
    const { page } = ctx
    const file = path.join(home, 'climanager', 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const d = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
    const send = (id: string, text: string) =>
        fetch(`${d.url}/v1/sessions/${id}/input`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${d.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ text })
        }).then((res) => res.status)

    for (const [id, agent, banner] of [
        ['t305-codex', 'codex', 'OpenAI Codex (mock)'],
        ['t305-claude', 'claude', 'Claude Code (mock)']
    ] as const) {
        await expect.poll(() => termText(page, id), { timeout: 15_000 }).toMatch(/[%$#] *$/m)
        await writeToTerminal(page, id, `node ${MOCK} --agent ${agent} --drop-enters 1 --transcript ${path.join(home, `${agent}.jsonl`)}\r`)
        await waitForBufferText(page, id, banner, 15_000)

        expect(await send(id, `T305 hello ${agent}`)).toBe(200)
        await waitForBufferText(page, id, `ANSWER[1]: T305 hello ${agent}`, 10_000)
        // one Enter more than needed would be harmless on an empty box, but the message goes out once
        const text = await termText(page, id)
        expect(text.split(`ANSWER[1]: T305 hello ${agent}`).length - 1).toBe(1)
        expect(text).not.toContain('ANSWER[2]')
    }
})

test('T305 a prompt OpenCode took and put back after a turn without an answer is sent once (e901c83a)', async () => {
    // OpenCode 2.5.1 at its provider's limit empties its input on Enter and puts the words back ~300 ms later. That is
    // OpenCode's alone (PR #392 review): Claude and Codex keep the general rule, where text still in the box is a lost Enter.
    test.setTimeout(120_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t305g-'))
    temps.push(home)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t305g', name: 'T305 give back', path: home, sessions: [{ id: 't305g-oc', name: 'opencode', cliToolName: 'opencode' }] }],
        {
            settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: path.join(home, 'climanager'), XDG_DATA_HOME: path.join(home, 'xdg') }
        }
    )
    const { page } = ctx
    const file = path.join(home, 'climanager', 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const d = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
    const id = 't305g-oc'
    await expect.poll(() => termText(page, id), { timeout: 15_000 }).toMatch(/[%$#] *$/m)
    await writeToTerminal(page, id, `OPENCODE_MOCK_GIVE_BACK=1 ${process.execPath} ${OPENCODE_MOCK}\r`)
    await waitForBufferText(page, id, 'OpenCode (mock)', 15_000)
    const sent = await fetch(`${d.url}/v1/sessions/${id}/input`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${d.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'T305 given back' })
    }).then(async (res) => ({ status: res.status, json: (await res.json()) as { submitted?: boolean } }))
    expect(sent.status).toBe(200)
    expect(sent.json.submitted).toBeUndefined()
    await waitForBufferText(page, id, 'GAVE BACK[1]: T305 given back', 10_000)
    // a second Enter would send it again: the mock answers the next prompt (ANSWER[1])
    await page.waitForTimeout(7_000)
    expect(await termText(page, id)).not.toContain('ANSWER[1]')
})
