import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { APP_ROOT, closeApp, launchAppWithWorkspaces } from './helpers'
import { Gold, until } from './opencode-gold/live'
import { provider, reply } from './opencode-gold/provider'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

async function restart(g: Gold) {
    // Relaunch with the exact userData left by the app, without seeding a resume id.
    const previous = g.app!
    await previous.app.close()
    const app = await electron.launch({
        args: [join(APP_ROOT, 'out/main/index.js')],
        env: { ...g.env, CLIMANGER_TEST_USERDATA: previous.userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1' }
    })
    previous.app = app
    previous.page = await app.firstWindow()
    g.page.setDefaultTimeout(5000)
    await g.page.getByText('Gold terminal', { exact: true }).first().click()
}

test('T1850 OpenCode /new drops the old link on the Mac and phone and through a real restart', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'gold-new-')))
    const server = await provider(reply)
    const g = new Gold(root, server.config)
    const owner = 'owner-t1850@example.com'
    const status = join(root, 'status.json')
    writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.invalid.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: owner } } }))
    g.env.CLIMANAGER_PHONE_TAILSCALE_STATUS = status
    const id = 't1830'
    const terminal = { id, name: 'Gold terminal' }
    const openChat = async () => {
        if (!await g.chat.isVisible()) await g.page.getByTestId('view-toggle-chat').click()
    }
    const fresh = async () => {
        await g.page.getByTestId('view-toggle-terminal').click()
        await g.key('/new')
        await g.key('\r', 0)
        expect(await until(async () => (await g.screen()).includes('Ask anything'))).toBe(true)
    }
    try {
        // Typed by the person in a shell, so no template command can incidentally reopen OpenCode.
        g.app = await launchAppWithWorkspaces([{ id: 'gold', name: 'Gold workspace', path: g.project, sessions: [terminal] }],
            { env: g.env, settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false } })
        g.page.setDefaultTimeout(6000)
        await g.page.getByText(terminal.name, { exact: true }).first().click()
        await g.key('opencode --standalone')
        await g.key('\r')
        expect(await until(async () => (await g.screen()).includes('Alpha Gold'), 10000)).toBe(true)
        await g.key('before-new')
        await g.key('\r')
        expect(await until(() => !!g.saved().cliSessionId, 8000)).toBe(true)
        const old = g.id = g.saved().cliSessionId
        await openChat()
        expect(await g.visibleAnswer('before-new')).toBe(true)

        const port = await g.page.evaluate(async () => (await window.api.getPhoneState()).port)
        const opened = g.app.app.waitForEvent('window')
        await g.app.app.evaluate(({ BrowserWindow, session }, o) => {
            const partition = 'gold-new'
            session.fromPartition(partition).webRequest.onBeforeSendHeaders((request, done) =>
                done({ requestHeaders: { ...request.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
            const phone = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition, backgroundThrottling: false } })
            void phone.loadURL('http://127.0.0.1:' + o.port + '/')
        }, { port, owner })
        const phone = await opened
        phone.setDefaultTimeout(6500)
        await phone.locator('[data-testid="phone-session-row"][data-session-id="' + id + '"]').click()
        const chat = phone.getByTestId('chat-view')
        await expect(chat.getByTestId('chat-answer')).toContainText(reply('before-new'))
        const draftTarget = await g.page.evaluate(async id => (await window.api.getConversation(id))?.draftTarget, id)
        expect(draftTarget).toBeTruthy()
        await fresh()
        await g.capture('new-home')
        await openChat()
        const clear = await until(async () => !g.saved().cliSessionId && await g.composer.isVisible() && await chat.getByTestId('chat-composer').isVisible() &&
            await g.chat.getByTestId('chat-turn').count() === 0 && await chat.getByTestId('chat-turn').count() === 0)
        // A composer that still has the old revision must not be allowed to send into either conversation.
        if (clear) {
            const stale = { text: 'stale-draft', draftTarget }
            const macResult = await g.page.evaluate(({ id, stale }) => window.api.sendChatMessage(id, stale.text, stale), { id, stale })
            const phoneResult = await phone.evaluate(async ({ id, stale }) => (await fetch('/api/phone/chat/' + id + '/send', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(stale)
            })).json(), { id, stale })
            for (const result of [macResult, phoneResult]) expect(result).toMatchObject({ status: 'rejected', reason: 'conversation_changed' })
        }
        await chat.getByTestId('chat-composer').fill('phone-first')
        await chat.getByTestId('chat-send').click()
        const linked = await until(() => !!g.saved().cliSessionId && g.saved().cliSessionId !== old, 6500)
        const untouched = !g.count('stale-draft') && g.count('before-new') === 1 && g.count('phone-first') === 0
        if (linked) g.id = g.saved().cliSessionId
        const own = linked && await g.visibleAnswer('phone-first') && g.count('phone-first') === 1 && !g.count('before-new') && !g.count('stale-draft') &&
            await until(async () => (await chat.getByTestId('chat-answer').allTextContents()).join('').includes(reply('phone-first')))
        await g.capture('phone-first')
        g.score('new-phone', '/new then phone-first', 'Mac and phone clear the old turns, then show a new conversation containing only the phone submission',
            clear && own && untouched, 'clear=' + clear + ', new=' + own + ', old untouched=' + untouched)
        await phone.close()
        await fresh()
        await g.capture('before-quit')
        await restart(g)
        const home = await until(async () => (await g.screen()).includes('Ask anything'), 7000)
        const empty = home && !g.saved().cliSessionId
        if (home) await g.capture('after-relaunch')
        const previous = g.id
        let sent = false
        if (empty) {
            await openChat()
            await g.send('mac-first')
            if (await until(() => !!g.saved().cliSessionId, 6000)) {
                const current = g.saved().cliSessionId
                const previousUnchanged = !g.count('mac-first')
                g.id = old
                const oldUnchanged = !g.count('mac-first')
                g.id = current
                sent = previousUnchanged && oldUnchanged && current !== old && current !== previous && await g.visibleAnswer('mac-first') && g.count('mac-first') === 1
            }
        }
        g.score('new-restart', '/new then quit before typing, relaunch and send mac-first', 'OpenCode reopens on its empty home and the Mac sends only to a fresh conversation',
            empty && sent, 'home=' + home + ', prior link=' + [old, previous].includes(g.saved().cliSessionId) + ', fresh=' + sent)
    } finally {
        try {
            if (g.app && g.id) await g.finish('unbound')
        } finally {
            if (g.app) await closeApp(g.app)
            server.close()
            rmSync(root, { recursive: true, force: true, maxRetries: 5 })
        }
    }
})

test('T1863 OpenCode /new never resends a startup prompt on relaunch', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'gold-prompt-')))
    const server = await provider()
    const g = new Gold(root, server.config)
    const prompt = 'check the sample'
    const initialCommand = 'opencode --standalone --prompt "' + prompt + '"'
    try {
        const terminal = { id: 't1830', name: 'Gold terminal', initialCommand }
        g.app = await launchAppWithWorkspaces([{ id: 'gold', name: 'Gold workspace', path: g.project, sessions: [terminal] }],
            { env: g.env, settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false } })
        await g.page.getByText(terminal.name, { exact: true }).first().click()
        expect(await until(() => !!g.saved()?.cliSessionId, 12000)).toBe(true)
        g.id = g.saved().cliSessionId
        expect(await until(async () => (await g.screen()).includes(reply(prompt)), 6000)).toBe(true)
        expect(server.prompts).toEqual([prompt])
        expect(g.count(prompt)).toBe(1)
        await g.capture('prompt')
        await g.key('/new')
        await g.key('\r')
        expect(await until(async () => !g.saved().cliSessionId && (await g.screen()).includes('Ask anything'), 7000)).toBe(true)
        const saved = g.saved().initialCommand
        await g.capture('before-quit')
        await restart(g)
        // Wait for a live composer, then watch for a delayed --prompt even if home appeared briefly.
        expect(await until(async () => (await g.screen()).includes('Alpha Gold'), 12000)).toBe(true)
        await until(() => server.prompts.length > 1, 4000)
        const screen = await g.capture('after-relaunch')
        const home = screen.text.includes('Ask anything') && !g.saved().cliSessionId
        const received = server.prompts.length - 1
        g.score('no-replay', initialCommand + ' → /new → quit → relaunch',
            'The initial prompt reaches the provider once. Relaunch opens an empty home and sends no prompt.',
            saved === 'opencode --standalone' && home && received === 0 && g.count(prompt) === 1,
            'first=1, after restart=' + received + ', home=' + home + ', saved=' + saved)
    } finally {
        try {
            if (g.app && g.id) await g.finish('promptRestart')
        } finally {
            if (g.app) await closeApp(g.app)
            server.close()
            rmSync(root, { recursive: true, force: true, maxRetries: 5 })
        }
    }
})
