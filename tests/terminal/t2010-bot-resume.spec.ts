import { expect, test, _electron as electron } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBotHome, readBotSession, writeBotSession } from '../../src/main/botHomes'
import { APP_ROOT, closeApp, fakeAgentShell, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, writeToTerminal } from './helpers'

const id = '014832aa-c909-4444-abcd-123456789012'
const other = '114832aa-c909-4444-abcd-123456789012'
const command = 'claude --model haiku'
const resume = command + ' --resume ' + id
const cases = ['next wake', 'row', 'slow shell', 'slower shell', 'restart', 'daemon handover', 'quote', 'wrong id', 'changed record', 'backup blocked', 'arrow', 'trust', 'visible']

for (const scenario of cases) {
    test('T2010 Claude bot · ' + scenario, async () => {
        test.setTimeout(120_000)
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bot-resume-')))
        const home = path.join(root, 'bots', 'helper')
        const folder = path.join(home, '.climanager')
        const backup = path.join(folder, 'previous-session.json')
        const transcript = path.join(root, 'chat.jsonl')
        const fake = fakeAgentShell(root)
        createBotHome(path.dirname(home), { name: 'helper', command })
        const record = { agent: 'claude', conversationId: id, command: 'claude', at: 1 }
        writeBotSession(home, record)
        const slow = scenario === 'slow shell' ? 150 : scenario === 'slower shell' ? 400 : 0
        if (slow) fs.appendFileSync(path.join(fake.env.ZDOTDIR, '.zshrc'), '\nzmodload zsh/zselect; zselect -t ' + slow + '\n')
        if (scenario === 'backup blocked') fs.mkdirSync(backup)
        if (scenario === 'slow shell') fs.writeFileSync(backup, 'earlier')
        const healthy = ['arrow', 'trust', 'visible'].includes(scenario)
        const daemon = scenario === 'daemon handover'
        const restart = scenario === 'restart' || daemon
        const env = { ...fake.env, HOME: root, CLIMANAGER_HOME: root, CLAUDE_CONFIG_DIR: path.join(root, 'config') }
        fs.writeFileSync(path.join(fake.bin, 'claude'), `#!/bin/sh
echo "claude $*" >> "$HOME/starts"
case " $* " in
    *" --resume "*)
        ${healthy ? ':' : `
        ${scenario === 'changed record' ? 'sleep 1.5' : ':'}
        printf '\\033[3'
        sleep .1
        printf '1mNo conversation found with ses'
        sleep .1
        printf 'sion ID: %s\\033[0m\\n' '${scenario === 'wrong id' ? other : id}'
        ${scenario === 'quote' ? ':' : 'exit 1'}`}
        ;;
esac
${scenario === 'trust' ? `printf 'Do you want to proceed?\\n\\342\\235\\257 1. Yes\\n  2. No\\nEsc to cancel\\n'; read answer; printf '\\033[2J\\033[H'` : healthy ? 'sleep 4' : ':'}
exec node "${REPO_ROOT}/scripts/mock-cli/chat-mock.cjs" --transcript "$HOME/chat.jsonl" --work-ms 200 "$@"
`)
        const lines = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []
        const starts = () => lines(path.join(root, 'starts'))
        const messages = () => lines(transcript).map(line => JSON.parse(line)).filter(e => e.type === 'user').map(e => e.message.content)
        const withChild = ['row', 'next wake', 'restart'].includes(scenario)
        const ctx = await launchAppWithWorkspaces([
            { id: 'ws', name: 'Project', path: root, sessions: [{ id: 's', name: 'Shell' }] },
            ...(withChild ? [{ id: 'home', name: 'helper', path: home, sessions: [{ id: 'original', name: 'helper', bot: 'helper' }] }] : [])
        ], {
            settings: { controlApi: { enabled: true, port: 0 }, keepSessionsAcrossRestarts: daemon }, env
        })
        try {
            const discovery = path.join(root, 'control-api.json')
            await expect.poll(() => fs.existsSync(discovery)).toBe(true)
            const api = async (route: string, body?: object) => {
                const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf8'))
                const response = await fetch(url + '/v1/' + route, {
                    method: body ? 'POST' : route.includes('/output') || route.endsWith('/relations') ? 'GET' : 'DELETE',
                    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                    body: JSON.stringify(body)
                })
                return response.json()
            }
            const sessions = () => ctx.page.evaluate(async () => (await window.api.getWorkspaces()).flatMap(w => w.sessions))
            const row = () => ctx.page.locator('[data-sidebar-bot="helper"] [data-sidebar-bot-row]')
            const wake = (prompt: string) => api('bots/helper/wake', { prompt })
            const parentOfChild = async () => (await api('sessions/s/relations')).relations
            const under = (sessionId: string) => [expect.objectContaining({ sessionId, direction: 'incoming', kind: 'manual' })]
            if (withChild) {
                await api('sessions/original/relations', { child: 's' })
                expect(await parentOfChild()).toEqual(under('original'))
                await api('sessions/original')
                await expect.poll(parentOfChild).toEqual([])
            }
            if (scenario === 'next wake') {
                const first = await wake('first')
                expect(first).toMatchObject({ status: 'resumed', promptSent: false })
                expect(messages()).toEqual([])
                expect(starts()).toEqual([resume])
                expect(readBotSession(home)).toBeNull()
                const next = await wake('second')
                expect(next).toMatchObject({ status: 'opened', promptSent: true })
                expect(next.sessionId).not.toBe(first.sessionId)
                expect(await parentOfChild()).toEqual(under(next.sessionId))
                await expect.poll(messages).toEqual([expect.stringMatching(/^You are helper,.*Your first message: second$/s)])
                return
            }
            if (scenario === 'arrow' || scenario === 'trust') {
                const opening = wake('hello')
                await expect.poll(starts).toEqual([resume])
                await ctx.page.waitForTimeout(700)
                await writeToTerminal(ctx.page, (await sessions()).find(s => s.bot === 'helper')!.id, scenario === 'arrow' ? '\x1b[B' : '\r')
                expect(await opening).toMatchObject({ status: 'resumed', promptSent: true })
                await expect.poll(messages).toEqual(['hello'])
                expect(readBotSession(home)?.conversationId).toBe(id)
                return
            }
            await row().waitFor()
            const since = Date.now()
            await row().click()
            await expect(ctx.page.getByTestId('chat-view').filter({ visible: true }).first()).toBeVisible()
            const visible = Date.now() - since
            console.log('Bot visible after', visible, 'ms')
            if (scenario === 'visible') expect(visible).toBeLessThan(3000)
            await expect.poll(starts, { timeout: 10_000 }).toEqual([resume])
            const session = (await sessions()).find(s => s.initialCommand === resume)!
            if (scenario === 'changed record') writeBotSession(home, { ...record, conversationId: other })
            if (healthy || ['quote', 'wrong id', 'changed record', 'backup blocked'].includes(scenario)) {
                await ctx.page.waitForTimeout(scenario === 'changed record' ? 3000 : 1500)
                expect(readBotSession(home)?.conversationId).toBe(scenario === 'changed record' ? other : id)
                expect((await sessions()).find(s => s.id === session.id)?.bot).toBe('helper')
                expect(fs.readdirSync(folder).filter(name => name.startsWith('previous-session') && fs.statSync(path.join(folder, name)).isFile())).toEqual([])
                return
            }
            if (process.env.BUG_SHOTS && scenario === 'row') {
                await ctx.page.waitForTimeout(1000)
                for (const width of [1280, 900]) {
                    await resizeMainWindow(ctx.app, width, 800)
                    await ctx.page.waitForTimeout(200)
                    await ctx.page.screenshot({ path: path.join(process.env.BUG_SHOTS, 'row-' + width + '.png') })
                }
            }
            await expect.poll(() => readBotSession(home)).toBeNull()
            expect(fs.existsSync(path.join(folder, 'session.json'))).toBe(false)
            if (scenario === 'slow shell') expect(fs.readFileSync(backup, 'utf8')).toBe('earlier')
            const kept = fs.readdirSync(folder).find(name => name.startsWith('previous-session') && (scenario !== 'slow shell' || name !== 'previous-session.json'))!
            expect(JSON.parse(fs.readFileSync(path.join(folder, kept), 'utf8'))).toMatchObject({ conversationId: id, agent: 'claude' })
            await expect(ctx.page.getByTestId('draft-handoff-notice')).toContainText('open the bot again', { ignoreCase: true })
            expect(starts()).toEqual([resume])
            if (restart) {
                if (daemon) {
                    // Simulate losing just the test window process. Its daemon keeps the shell.
                    const child = ctx.app.process()
                    const exited = new Promise(resolve => child.once('exit', resolve))
                    child.kill('SIGKILL')
                    await exited
                } else await ctx.app.close()
                ctx.app = await electron.launch({
                    args: [path.join(APP_ROOT, 'out/main/index.js')],
                    env: { ...process.env, CLIMANGER_TEST_USERDATA: ctx.userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
                })
                ctx.page = await ctx.app.firstWindow()
                await row().waitFor()
                await expect.poll(() => fs.existsSync(discovery)).toBe(true)
            }
            if (daemon) {
                const output = async () => (await api('sessions/' + session.id + '/output?mode=tail&lines=100')).lines?.join('')
                await expect.poll(output, { timeout: 10_000 }).toContain('No conversation found')
                expect(starts()).toEqual([resume])
            }
            if (restart || scenario === 'slower shell') {
                await api('sessions/' + session.id)
                await expect.poll(async () => (await sessions()).some(s => s.id === session.id)).toBe(false)
                expect(readBotSession(home)).toBeNull()
            }
            await row().click()
            await expect.poll(() => starts().at(-1), { timeout: 12_000 }).toMatch(/^claude --model haiku(?: --session-id \S+)?$/)
            const reopened = (await sessions()).find(s => s.bot === 'helper')!
            expect(reopened).toMatchObject({ botPreamble: true, initialCommand: command })
            if (withChild) await expect.poll(parentOfChild).toEqual(under(reopened.id))
        } finally {
            await closeApp(ctx)
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })
        }
    })
}
