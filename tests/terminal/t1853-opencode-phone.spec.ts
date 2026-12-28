import { expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp, launchAppWithWorkspaces } from './helpers'
import { sandbox } from './fixtures/fake-ssh-host'
import { useRemote } from './opencode-gold/remote'
import { Gold, until } from './opencode-gold/live'
import { openPhone, tailscaleStatus } from './opencode-gold/phone'
import { provider, question, reply } from './opencode-gold/provider'

test.skip(!process.env.GOLD_OUT, 'Opt in with GOLD_OUT and OpenCode v2.5.1')

test('T1853 phone Chat answers a real OpenCode question by touch', () => answerQuestion(false))
test('T1897 phone Chat answers a wide OpenCode question on a mock remote host', () => answerQuestion(true))

async function answerQuestion(remote: boolean) {
    const host = remote ? sandbox() : undefined
    const prefix = remote ? 'remote-phone' : 'phone'
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'gold-phone-')))
    const server = await provider()
    let gold: Gold | undefined
    try {
        const g = gold = new Gold(root, server.config)
        if (host) useRemote(g, host)
        const session = { id: 't1830', name: 'Gold terminal', ...(g.remote ? { remote: g.remote } : { initialCommand: g.initialCommand }) }
        const status = tailscaleStatus(root)
        g.app = await launchAppWithWorkspaces([{ id: 'gold', name: 'Gold workspace', path: g.project, sessions: [session] }], {
            env: { ...g.env, CLIMANAGER_PHONE_TAILSCALE_STATUS: status, CLIMANAGER_TEST_MAC_NAME: 'Gold Mac' },
            config: g.remote ? { remoteHosts: [{ id: 'gold-host', name: 'Gold', target: g.remote.host, enabled: true, createdAt: 1 }] } : {},
            settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false }
        })
        await g.page.getByText(session.name, { exact: true }).first().click()
        expect(await until(async () => (await g.screen()).includes('Alpha Gold'), 12000)).toBe(true)
        await g.key('first-message')
        await g.key('\r')
        const bound = () => remote ? g.saved()?.remote?.conversation?.id : g.saved()?.cliSessionId
        expect(await until(() => !!bound(), remote ? 18000 : 8000)).toBe(true)
        g.id = bound()

        const state = await g.page.evaluate(() => window.api.getPhoneState())
        if (!state.running || !state.port) throw new Error('Test phone server did not start')
        const { phone, tap, capture } = await openPhone(g.app.app, state.port)
        await tap(phone.locator('[data-testid="phone-session-row"][data-session-id="' + session.id + '"]'))
        await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-lens', 'chat')
        const chat = phone.getByTestId('chat-view')
        const answer = (text: string) => chat.getByTestId('chat-answer').filter({ hasText: reply(text) })
        await expect(answer('first-message')).toBeVisible()
        if (remote) await g.page.evaluate(() => window.api.resizeTerminal('t1830', 160, 36))
        await chat.getByTestId('chat-composer').fill('question')
        await tap(chat.getByTestId('chat-send'))
        const card = chat.getByTestId('chat-prompt-card')
        await expect(card).toHaveAttribute('data-answerable', 'true')
        await expect(card.getByTestId('chat-prompt-question')).toContainText(question)
        const options = card.getByTestId('chat-prompt-option')
        await expect(options.filter({ hasText: 'Blue' })).toBeInViewport()
        const red = options.filter({ hasText: 'Red' })
        await expect(red).toBeInViewport()
        const heading = phone.getByTestId('phone-header-status')
        await expect(heading).toHaveAttribute('data-state', 'waiting')
        const pending = await g.capture('phone-question')
        expect(pending.text).toContain(question)
        if (remote) expect(pending.text).toContain('~/project')
        expect(pending.waiting).toBe(true)
        mkdirSync(process.env.GOLD_OUT!, { recursive: true })
        await capture(prefix + '-question')
        if (!remote) await expect(chat.getByText(/Could not confirm submission/)).toHaveCount(0)
        await tap(red)
        await expect(card).toHaveCount(0)
        await expect(answer('question')).toBeInViewport()
        expect(await until(async () => (await g.output()).session.state === 'idle')).toBe(true)
        await expect(heading).toHaveAttribute('data-state', /^(idle|done)$/)
        await capture(prefix + '-answered')
        await expect(chat.getByText(/Could not confirm submission/)).toHaveCount(0)
        expect(g.count('question')).toBe(1)
        const results = g.rows().flatMap(row => row.parts).filter(part => part.name === 'question')
        expect(results).toHaveLength(1)
        expect(results[0].state?.status).toBe('completed')
        const recorded = results[0].state?.content?.[0].text?.includes('"' + question + '"="Red"') === true
        g.score('phone-question', 'Phone Chat → question → Red', 'Phone answer matches SQLite and the question card closes',
            recorded, 'Red recorded=' + recorded + ', response shown on phone')
        await g.finish(prefix)
        expect(recorded).toBe(true)
    } finally {
        try {
            if (gold?.app) await closeApp(gold.app)
        } finally {
            server.close()
            if (host) rmSync(host.root, { recursive: true, force: true })
            rmSync(root, { recursive: true, force: true, maxRetries: 5 })
        }
    }
}
