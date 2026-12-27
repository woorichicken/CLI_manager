import { test, expect } from '@playwright/test'
import { execFile } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { closeApp, launchAppWithWorkspaces, writeToTerminal } from './helpers'

// Requires an isolated, offline CLI launcher. ESC closes the real menu without confirming a choice.
test.skip(!process.env.GOLD_LAUNCH || !process.env.GOLD_AGENT || !process.env.GOLD_OUT || !process.env.GOLD_CLIM, 'Opt in with a sandboxed offline CLI')
for (const agent of ['claude', 'codex'] as const) {
    test('T1854 ' + agent + ' command menus via Chat and clim send', async () => {
        test.skip(process.env.GOLD_AGENT !== agent)
        const root = process.env.HOME!
        const id = 't1854-' + agent
        const project = join(root, 'work')
        const env = {
            HOME: root, ZDOTDIR: root, SHELL: '/bin/zsh', PATH: process.env.PATH!, LANG: 'en_US.UTF-8',
            CLAUDE_CONFIG_DIR: root, CODEX_HOME: join(root, 'codex'), CLIMANAGER_HOME: join(root, 'control')
        }
        const app = await launchAppWithWorkspaces([{ id: 'menu', name: 'Menu', path: project, sessions: [{ id, name: id, cliToolName: agent }] }],
            { env, settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } } })
        const { page } = app
        const read = async (): Promise<string> => {
            const { url, token } = JSON.parse(readFileSync(join(env.CLIMANAGER_HOME, 'control-api.json'), 'utf8'))
            const result = await fetch(url + '/v1/sessions/' + id + '/output', { headers: { Authorization: 'Bearer ' + token, 'X-Client-Name': 'gold' } })
            const data = await result.json()
            return data.lines.filter((s: string) => !s.includes(process.env.GOLD_LAUNCH!)).map((s: string) => s.trimEnd()).join('\n')
                .replaceAll(root, '<home>').replaceAll('/private<home>', '<home>')
        }
        const save = async (name: string) => {
            const screen = await read()
            writeFileSync(join(process.env.GOLD_OUT!, name + '.txt'), screen)
            return screen
        }
        const claude = agent === 'claude'
        try {
            await page.locator('[data-session-item="' + id + '"]').first().click()
            await writeToTerminal(page, id, process.env.GOLD_LAUNCH! + '\r')
            await expect.poll(() => save('ready'), { timeout: 15000 }).toMatch(claude ? /Claude Code v/ : /OpenAI Codex \(v/)
            await page.waitForTimeout(claude ? 900 : 3800)
            if (!claude) await expect.poll(read, { timeout: 8000 }).toMatch(/› Ask Codex to do anything\s*\n/)
            for (const command of ['model', 'permissions']) {
                const heading = command === 'model' ? (claude ? /Select model/i : /Select Model and Effort/) : (claude ? /Recently blocked|Add a new rule/ : /Update Model Permissions/)
                for (const channel of ['chat', 'clim']) {
                    const text = '/' + command
                    const response = channel === 'chat'
                        ? await page.evaluate(({ id, text }) => window.api.sendChatMessage(id, text), { id, text })
                        : await promisify(execFile)(process.execPath, [process.env.GOLD_CLIM!, 'send', id, text], { cwd: project, env, timeout: 12000 })
                            .then(() => ({ status: 'sent' }), e => ({ status: 'error', notice: String(e.stderr).slice(0, 200), code: e.code }))
                    await page.waitForTimeout(300)
                    const open = heading.test(await save(channel + '-' + command))
                    console.log('MENU', JSON.stringify({ agent, command, channel, response, open }))
                    expect.soft(open).toBe(true)
                    // Measure parity with main on both sides of the API. clim's own post-check cannot
                    // find the command in Claude's panel (6) or reads the Codex selection as text (14).
                    // Report nonzero CLI exits separately, even when the menu opened.
                    if (channel === 'chat' || response.status === 'sent') expect.soft(response).toEqual({ status: 'sent' })
                    else expect.soft(response).toMatchObject({ status: 'error', code: claude ? 6 : 14 })
                    if (!open) continue
                    await writeToTerminal(page, id, '\x1b')
                    await expect.poll(read).not.toMatch(heading)
                    await page.waitForTimeout(500)
                }
            }
        } finally {
            await closeApp(app)
        }
    })
}
