import { test, expect, type Page, type Locator, type CDPSession } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inputHash } from '../../src/main/ApiInputLog'
import type { HideRule } from '../../src/shared/chatVisibility'
import { splitReply } from '../../src/shared/replyTo'
import { unwrapPastes } from '../../src/main/transcript/claudeTranscript'
import { closeApp, launchAppWithWorkspaces, waitForBufferText, type LaunchResult } from './helpers'
import { conversation, mockAgent, resize, showChat, writeClaude } from './fixtures/starred'

const AGENT = '18950000-0000-4000-8000-000000000001'
const OWNER = 'reader@example.test'
const MINE = 'Check the date picker before release.'
const OTHER = 'The release notes are ready.'
const NOTICE = 'The review window closes tomorrow.'
const FOLLOWUP = 'Include tomorrow in that check.'
const SHOTS = process.env.T1895_SHOTS
const LABEL = process.env.T1895_LABEL ?? 'after'

let home = ''
let ctx: LaunchResult | undefined
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    if (home) fs.rmSync(home, { recursive: true, force: true })
})

async function launch(mockFlags = '', mine = MINE, hideRules: HideRule[] = []): Promise<{ app: LaunchResult['app']; page: Page; transcript: string }> {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1895-')))
    const project = path.join(home, 'release')
    const claude = path.join(home, 'claude')
    fs.mkdirSync(project)
    const id = conversation(1895)
    const transcript = writeClaude(claude, project, id, [
        OTHER, 'I will check the setup guide.',
        NOTICE, 'I have recorded the review date.',
        mine, 'I will test which dates can be selected.'
    ])
    const entries = fs.readFileSync(transcript, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({
        BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] },
        User: { '42': { LoginName: OWNER } }
    }))
    ctx = await launchAppWithWorkspaces([{ id: 'w-t1895', name: 'Release', path: project, sessions: [
        { id: AGENT, name: 'Date picker', cliSessionId: id, cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin'), transcript, 'claude', `--work-ms 4600 --restore-on-esc ${mockFlags}`) }
    ] }], {
        settings: { chat: { hideRules }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false, showSessionStatus: false, portMonitorEnabled: false },
        env: { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile },
        userDataFiles: {
            'api-inputs.json': JSON.stringify({ version: 1, sessions: { [AGENT]: [
                { h: inputHash(OTHER), at: Date.parse(entries[0].timestamp), fromName: 'Release notes' },
                { h: inputHash(NOTICE), at: Date.parse(entries[2].timestamp), client: 'notice' }
            ] } })
        }
    })
    await resize(ctx.app, 1200, 780)
    await waitForBufferText(ctx.page, AGENT, 'Claude Code (mock)', 15_000)
    return { ...ctx, transcript }
}

const ownTurn = (chat: Locator, text: string): Locator => chat.locator('[data-role="user"][data-turn-index]').filter({ hasText: text }).first()
const composer = (chat: Locator): Locator => chat.getByTestId('chat-composer')
const replyCard = (chat: Locator): Locator => chat.getByTestId('chat-reply-card')

async function shot(page: Page, suffix: string): Promise<void> {
    if (!SHOTS) return
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${suffix}.png`), animations: 'disabled', scale: 'css' })
}

async function expectSameReplySize(chat: Locator, mine: Locator): Promise<void> {
    const reply = mine.getByTestId('chat-reply')
    const answer = chat.locator('[data-role="assistant"]').last().getByTestId('chat-reply')
    const icon = answer.locator('svg')
    await expect(reply).toHaveCSS('font-size', await answer.evaluate((button) => getComputedStyle(button).fontSize))
    await expect(reply.locator('svg')).toHaveCSS('width', await icon.evaluate((svg) => getComputedStyle(svg).width))
    await expect(reply.locator('svg')).toHaveCSS('height', await icon.evaluate((svg) => getComputedStyle(svg).height))
    if ((await chat.getAttribute('data-touch')) === 'true') {
        expect((await reply.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        expect((await answer.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
}

async function changeChatZoom(page: Page, chat: Locator, zoom: '1' | '1.25'): Promise<void> {
    await page.evaluate((value) => {
        localStorage.setItem('chat-zoom', value)
        window.dispatchEvent(new StorageEvent('storage', { key: 'chat-zoom', newValue: value }))
    }, zoom)
    await expect(chat.locator('.chat-main')).toHaveCSS('zoom', zoom)
}

function lastPrompt(transcript: string): string {
    const rows = fs.readFileSync(transcript, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    return unwrapPastes(rows.filter((row) => row.type === 'user' && typeof row.message?.content === 'string').at(-1).message.content)
}

test('T1895 Mac shows Reply beside star and copy, with selection, sending and a jump back', async () => {
    test.setTimeout(55_000)
    const { app, page, transcript } = await launch()
    await showChat(page, AGENT)
    const chat = page.getByTestId('chat-view').locator('visible=true')
    const mine = ownTurn(chat, MINE)
    for (const width of [1200, 900]) {
        await resize(app, width, 780)
        await page.waitForFunction((expected) => innerWidth === expected, width)
        await mine.hover()
        await shot(page, String(width))
    }

    const reply = mine.getByRole('button', { name: 'Reply', exact: true })
    await expect(reply).toBeVisible({ timeout: 2500 })
    await expectSameReplySize(chat, mine)
    await changeChatZoom(page, chat, '1.25')
    await expectSameReplySize(chat, mine)
    await changeChatZoom(page, chat, '1')
    await expect(mine.getByTestId('chat-star')).toBeVisible()
    await expect(mine.getByTestId('chat-copy-mine')).toBeVisible()
    for (const [text, label] of [[OTHER, 'From Release notes'], [NOTICE, 'Session notice']]) {
        const incoming = ownTurn(chat, text)
        await expect(incoming.getByTestId('chat-api-mark')).toHaveText(label)
        await expect(incoming.getByTestId('chat-reply')).toHaveCount(0)
    }
    const box = composer(chat)
    await box.fill(FOLLOWUP)
    await reply.click()
    await expect(replyCard(chat)).toContainText('Reply to your message')
    await expect(replyCard(chat)).toContainText(MINE)
    await expect(box).toHaveValue(FOLLOWUP)
    await box.press('Enter')
    await expect.poll(() => splitReply(lastPrompt(transcript)).words).toBe(FOLLOWUP)
    expect(lastPrompt(transcript)).toMatch(/^\[Reply\] To my message of /)
    const sent = ownTurn(chat, FOLLOWUP)
    const quote = sent.getByTestId('chat-reply-quote')
    await expect(quote).toContainText('You')
    await quote.click()
    await expect(mine).toHaveAttribute('data-message-found', '')
    await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
            configurable: true,
            value: async (text: string) => { document.body.dataset.testClipboard = text }
        })
    })
    await sent.getByTestId('chat-copy-mine').click()
    await expect(page.locator('body')).toHaveAttribute('data-test-clipboard', FOLLOWUP)

    await sent.getByTestId('chat-star').click()
    await page.getByTestId('sidebar-starred-toggle').click()
    await expect(page.getByTestId('sidebar-starred-words')).toHaveText(FOLLOWUP)
    await page.getByTestId('sidebar-starred-toggle').click()
    await mine.scrollIntoViewIfNeeded()
    const words = mine.getByText(MINE, { exact: true })
    const area = (await words.boundingBox())!
    await page.mouse.move(area.x + 1, area.y + area.height / 2)
    await page.mouse.down()
    await page.mouse.move(area.x + area.width - 1, area.y + area.height / 2, { steps: 9 })
    await page.mouse.up()
    await chat.getByTestId('chat-reply-selection').click()
    await expect(replyCard(chat)).toContainText('Check the date picker')
})

test('T1895 Mac jumps back from a selection spanning a session link and an attachment chip', async () => {
    const source = 'Compare Release notes (climanager://session/18950000) with @/tmp/climanager-chat/checklist.pdf before launch.'
    const { page, transcript } = await launch('', source)
    await showChat(page, AGENT)
    const chat = page.getByTestId('chat-view').locator('visible=true')
    const mine = ownTurn(chat, 'before launch.')
    await expect(mine.getByTestId('chat-session-link')).toBeVisible()
    await expect(mine.getByTestId('chat-attachment-chip')).toBeVisible()
    const words = mine.locator('[data-chat-message-words]')
    await words.scrollIntoViewIfNeeded()
    const excerpt = await words.evaluate((host) => {
        const range = document.createRange()
        range.selectNodeContents(host)
        const selection = window.getSelection()!
        selection.removeAllRanges()
        selection.addRange(range)
        return selection.toString()
    })
    expect(excerpt).toContain('Attached file')
    expect(source).not.toContain(excerpt)
    await chat.getByTestId('chat-reply-selection').click()
    await expect(replyCard(chat)).toContainText('Attached file')
    const box = composer(chat)
    await box.fill(FOLLOWUP)
    await box.press('Enter')
    await expect.poll(() => splitReply(lastPrompt(transcript)).words).toBe(FOLLOWUP)
    await ownTurn(chat, FOLLOWUP).getByTestId('chat-reply-quote').click()
    await expect(mine).toHaveAttribute('data-message-found', '')
})

test('T1895 Mac keeps the quote with the message after Stop and when editing a queued reply', async () => {
    test.setTimeout(50_000)
    const { page, transcript } = await launch('--wrap-box')
    await showChat(page, AGENT)
    const chat = page.getByTestId('chat-view').locator('visible=true')
    const mine = ownTurn(chat, MINE)
    const box = composer(chat)
    await mine.getByTestId('chat-reply').click()
    await box.fill('Stop this follow-up.')
    await box.press('Enter')
    await expect.poll(() => splitReply(lastPrompt(transcript)).words).toBe('Stop this follow-up.')
    await chat.getByTestId('chat-stop').click()
    await waitForBufferText(page, AGENT, 'INTERRUPTED', 5_000)
    await expect(box).toHaveValue('Stop this follow-up.')
    await expect(replyCard(chat)).toContainText(MINE)
    await chat.getByTestId('chat-reply-remove').click()
    await box.fill('Run the date checks.')
    await box.press('Enter')
    await expect.poll(() => lastPrompt(transcript)).toBe('Run the date checks.')
    await expect(chat.getByTestId('chat-stop')).toBeVisible()
    await mine.getByTestId('chat-reply').click()
    await box.fill('Queue this follow-up.')
    await box.press('Enter')
    const queued = chat.getByTestId('chat-queued-item')
    await expect(queued.getByTestId('chat-reply-quote')).toContainText(MINE)
    await queued.getByTestId('chat-queued-edit').click()
    await expect(box).toHaveValue('Queue this follow-up.')
    await expect(replyCard(chat)).toContainText(MINE)
})

async function tap(cdp: CDPSession, target: Locator): Promise<void> {
    await target.scrollIntoViewIfNeeded()
    const { x, y, width, height } = (await target.boundingBox())!
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + width / 2, y: y + height / 2 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

for (const theme of ['light', 'dark'] as const) {
    test(`T1895 phone 344 ${theme}: reply to my message and return to it`, async () => {
        test.setTimeout(45_000)
        const { app, page, transcript } = await launch()
        await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((state) => state.port ?? 0))).toBeGreaterThan(0)
        const port = await page.evaluate(() => window.api.getPhoneState().then((state) => state.port))
        const opened = app.waitForEvent('window')
        await app.evaluate(({ BrowserWindow, session }, { owner, port }) => {
            const partition = 't1895-phone'
            session.fromPartition(partition).webRequest.onBeforeSendHeaders((details, callback) => {
                callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': owner, 'X-Forwarded-For': '100.101.102.103' } })
            })
            const win = new BrowserWindow({ width: 344, height: 746, useContentSize: true, show: false, webPreferences: { partition, backgroundThrottling: false } })
            void win.loadURL(`http://127.0.0.1:${port}/`)
        }, { owner: OWNER, port })
        const phone = await opened
        await phone.waitForLoadState('domcontentloaded')
        const cdp = await phone.context().newCDPSession(phone)
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 344, height: 746, deviceScaleFactor: 3, mobile: true })
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
        await phone.evaluate((value) => localStorage.setItem('phone-theme', value), theme)
        await phone.reload()
        await tap(cdp, phone.locator(`[data-testid="phone-session-row"][data-session-id="${AGENT}"]`))
        const chat = phone.getByTestId('chat-view')
        const mine = ownTurn(chat, MINE)
        await mine.scrollIntoViewIfNeeded()
        await shot(phone, `344-${theme}`)

        const reply = mine.getByRole('button', { name: 'Reply', exact: true })
        await expect(reply).toBeVisible({ timeout: 2500 })
        await expectSameReplySize(chat, mine)
        await changeChatZoom(phone, chat, '1.25')
        await expectSameReplySize(chat, mine)
        await changeChatZoom(phone, chat, '1')
        await tap(cdp, reply)
        await expect(replyCard(chat)).toContainText(MINE)
        await phone.keyboard.type(FOLLOWUP)
        await tap(cdp, chat.getByTestId('chat-send'))
        await expect.poll(() => splitReply(lastPrompt(transcript)).words).toBe(FOLLOWUP)
        const quote = ownTurn(chat, FOLLOWUP).getByTestId('chat-reply-quote')
        await tap(cdp, quote)
        await expect(mine).toHaveAttribute('data-message-found', '')
        if (theme === 'light') {
            await mine.locator('[data-chat-message-words]').evaluate((host) => {
                const node = host.firstChild!
                window.getSelection()!.setBaseAndExtent(node, 10, node, 21)
            })
            const selection = chat.getByTestId('chat-reply-selection')
            await expect(selection).toHaveText('Reply to selection')
            await tap(cdp, selection)
            await expect(replyCard(chat).getByText('date picker', { exact: true })).toBeVisible()
        }
    })
}

test('T1898 a hidden message keeps its menu, reply and star, and both links open its group', async () => {
    const { page } = await launch('', MINE, [
        { id: 'dates', name: 'Dates', enabled: true, match: 'startsWith', text: 'Check the date', action: 'hide' },
        { id: 'other', name: 'Release', enabled: true, match: 'startsWith', text: OTHER, action: 'hide' }
    ])
    await showChat(page, AGENT)
    const chat = page.getByTestId('chat-view').locator('visible=true')
    const group = chat.getByTestId('chat-hidden').filter({ hasText: 'Dates' })
    const mine = chat.locator('[data-turn-index="4"]')
    await group.getByRole('button', { name: 'Show' }).click()
    await mine.locator('[data-chat-message-words]').click({ button: 'right' })
    await expect(page.getByTestId('chat-menu-hide')).toBeVisible()
    await page.getByTestId('chat-menu-reply').click({ timeout: 3000 })
    await expect(replyCard(chat)).toContainText(MINE)
    await mine.getByTestId('chat-star').click()
    await expect(mine.getByTestId('chat-star')).toHaveAttribute('aria-pressed', 'true')
    await composer(chat).fill(FOLLOWUP)
    await composer(chat).press('Enter')
    const quote = chat.getByTestId('chat-reply-quote')
    await expect(quote).toBeVisible()
    await group.getByRole('button', { name: 'Collapse' }).click()
    await expect(mine).toHaveCount(0)
    await quote.click()
    await expect(mine).toHaveAttribute('data-message-found', '')
    await expect(mine).toBeInViewport()
    await group.getByRole('button', { name: 'Collapse' }).click()
    await expect(mine).toHaveCount(0)
    await page.getByTestId('sidebar-starred-toggle').click()
    await page.getByTestId('sidebar-starred-words').click()
    await expect(mine).toHaveAttribute('data-star-found', '')
    await expect(mine).toBeInViewport()
    await expect(chat.getByTestId('chat-hidden').first()).toContainText('2 hidden')
})
