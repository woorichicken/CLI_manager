import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeApp, fakeAgentShell, launchAppWithWorkspaces, REPO_ROOT, waitForBufferText } from './helpers'

for (const deferred of [true, false]) {
    test(deferred ? 'T1938 Codex receives a separate first input before a notice' : 'T1938 an idle Codex gets a stranded notice once after three lost Enters', async () => {
        const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'notice-order-')))
        const { bin, env } = fakeAgentShell(home)
        const mock = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
        const log = path.join(home, 'messages.jsonl')
        const prompts = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
            .map(line => JSON.parse(line)).filter(row => row.payload?.type === 'user_message').map(row => row.payload.message) : []
        const command = path.join(bin, 'codex')
        fs.writeFileSync(command, `#!/bin/sh\nexec node '${mock}' --agent codex --transcript '${log}' --work-ms 500 --drop-enters ${deferred ? 0 : 3}\n`)
        const root = path.join(home, 'control')
        const app = await launchAppWithWorkspaces([{ id: 'w', name: 'Order', path: home, sessions: [] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { ...env, CLIMANAGER_HOME: root, CODEX_HOME: path.join(home, 'cx'), CLAUDE_CONFIG_DIR: path.join(home, 'cc'), CLIMANAGER_TEST_NOTICE_TICK_MS: '200' }
        })
        try {
            const { url, token } = JSON.parse(fs.readFileSync(path.join(root, 'control-api.json'), 'utf8'))
            const post = async (route: string, body: object) => {
                const response = await fetch(url + '/v1/' + route, {
                    method: 'POST', body: JSON.stringify(body),
                    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Client-Name': 'order' }
                })
                expect(response.ok).toBe(true)
                return response.json()
            }
            const { notice } = await post('notices', { text: 'Check the build.', to: { all: true }, untilReleased: true })
            const opened = await post('sessions', { path: home, command, deferNotices: deferred })
            const id = opened.session.id
            await waitForBufferText(app.page, id, 'OpenAI Codex (mock)', 15_000)
            const row = () => JSON.parse(fs.readFileSync(path.join(app.userDataDir, 'config.json'), 'utf8')).notices.find((n: { id: string }) => n.id === notice.id).sessions[id]
            const first = 'Run the tests.'
            if (deferred) {
                await app.page.waitForTimeout(4000)
                expect(prompts()).toEqual([])
                expect(row()?.pending?.reason).toBe('starting')
                await post('sessions/' + id + '/input', { text: first, refuseDraft: true, requireAgent: true })
            }
            await expect.poll(() => row()?.sentAt, { timeout: 19_000 }).toBeDefined()
            expect(prompts()).toEqual(deferred ? [first, notice.line] : [notice.line])
        } finally {
            await closeApp(app)
            fs.rmSync(home, { recursive: true, force: true })
        }
    })
}
