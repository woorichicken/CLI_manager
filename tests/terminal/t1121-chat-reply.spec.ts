import { test, expect, type CDPSession, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { splitReply, withReply } from '../../src/shared/replyTo'
import { unwrapPastes } from '../../src/main/transcript/claudeTranscript'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText } from './helpers'

/**
 * T1121 — b7e9d057 («답장하기 … 해당 답변에 대해서 회신»): Reply under an answer, or beside the words picked in it, puts
 * the answer as a quote over the message box; the message goes with it, its bubble shows it, and a press on it goes to
 * that answer. Mac and phone. T1121_SHOTS=<dir> (+ T1121_LABEL) keeps pictures; T1121_BEFORE=1 only takes those of an old build.
 */

const AGENT = '11210000-0000-4000-8000-000000001121'
const OTHER = '11210000-0000-4000-8000-000000001122'
const CONVERSATION = '00000000-0000-4000-8000-000000011210'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const OWNER = 'me@example.com'
const SHOTS = process.env.T1121_SHOTS
const LABEL = process.env.T1121_LABEL ?? 'after'
const BEFORE = process.env.T1121_BEFORE === '1'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const RULES = '취소 규칙은 세 줄이면 충분합니다.\n\n1. **하루 전까지:** 전액 돌려줍니다.\n2. **당일:** 절반만 돌려줍니다.\n3. **예약 시간이 지나면:** 돌려주지 않습니다.\n\n예약 단추 바로 위에 두면 누르기 전에 읽습니다.'
const TALK = [
    '예약 화면에서 먼저 고칠 것 세 가지만 골라줘',
    '먼저 고칠 것은 세 가지입니다.\n\n1. **날짜 고르기:** 지난 날짜도 눌려서 오류가 납니다.\n2. **취소 규칙:** 어디에도 적혀 있지 않아 문의가 많습니다.\n3. **알림:** 예약한 것을 잊는 분이 많습니다.',
    '취소 규칙은 어떻게 적으면 좋을까?',
    RULES,
    '알림 문구도 정해줘',
    '알림은 두 번이면 충분합니다.\n\n- **하루 전 저녁 7시:** 「내일 2시에 예약이 있어요」\n- **한 시간 전:** 「한 시간 뒤에 만나요」'
]

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(350)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

interface World {
    app: ElectronApplication
    page: Page
    transcript: string
    port: () => Promise<number>
}

async function open(options: { talk?: string[]; flags?: string; start?: number; chat?: Record<string, unknown> } = {}): Promise<World> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1121-'))
    const project = path.join(home, 'project')
    const claudeDir = path.join(home, 'claude')
    fs.mkdirSync(path.join(claudeDir, 'skills', 'eli5'), { recursive: true })
    fs.writeFileSync(path.join(claudeDir, 'skills', 'eli5', 'SKILL.md'), '---\nname: eli5\ndescription: Explain simply\n---\nbody\n')
    fs.mkdirSync(project)
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CONVERSATION}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    const talk = options.talk ?? TALK
    const start = options.start ?? Date.now() - 3_600_000
    fs.writeFileSync(transcript, talk.map((text, i) => JSON.stringify({
        type: i % 2 ? 'assistant' : 'user', uuid: `u-${i}`, parentUuid: i ? `u-${i - 1}` : null, timestamp: new Date(start + i * 7_000).toISOString(), sessionId: CONVERSATION, cwd: project,
        message: { role: i % 2 ? 'assistant' : 'user', content: i % 2 ? [{ type: 'text', text }] : text }
    })).join('\n') + '\n')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t1121', name: '예약 앱', path: project, sessions: [
            { id: AGENT, name: '예약 화면 개선', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --continue ${options.flags ?? ''}` },
            { id: OTHER, name: '결제 화면 시안' }
        ] }],
        { settings: { phone: { enabled: true, port: 0 }, showSessionStatus: false, showHomeWorkspace: false, ...(options.chat ? { chat: options.chat } : {}) }, env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile } }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, AGENT, 'Claude Code (mock)', 30_000)
    const phonePort = async (): Promise<number> => {
        await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((state) => state.running)), { timeout: 15_000 }).toBe(true)
        return (await page.evaluate(() => window.api.getPhoneState())).port ?? 0
    }
    return { app, page, transcript, port: phonePort }
}

async function openChat(page: Page): Promise<Locator> {
    await page.locator(`[data-session-item="${AGENT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').first().click()
    const chat = page.locator(`[data-testid="chat-view"][data-session-id="${AGENT}"]:visible`)
    await expect(chat.getByTestId('chat-turn').first()).toBeVisible({ timeout: 15_000 })
    // the box takes the keyboard a moment after the view opens: that would move a selection
    await page.waitForTimeout(700)
    return chat
}

/** What the person's messages were, as the agent's own record has them. */
function sentTo(transcript: string): string[] {
    return fs.readFileSync(transcript, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { type: string; isMeta?: boolean; message?: { content?: unknown } })
        .flatMap((row) => (row.type === 'user' && !row.isMeta && typeof row.message?.content === 'string' ? [unwrapPastes(row.message.content)] : []))
}

const turnAt = (chat: Locator, index: number): Locator => chat.locator(`[data-testid="chat-turn"][data-turn-index="${index}"]`)

async function wordsBox(turn: Locator, words: string): Promise<{ x: number; y: number; width: number; height: number }> {
    return turn.evaluate((host, text) => {
        const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const at = node.textContent!.indexOf(text)
            if (at < 0) continue
            const range = document.createRange()
            range.setStart(node, at)
            range.setEnd(node, at + text.length)
            const { x, y, width, height } = range.getBoundingClientRect()
            return { x, y, width, height }
        }
        throw new Error(`no «${text}»`)
    }, words)
}

async function drag(page: Page, turn: Locator, words: string): Promise<{ x: number; y: number; width: number; height: number }> {
    const box = await wordsBox(turn, words)
    await page.mouse.move(box.x + 1, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()
    return box
}

test('T1121 Mac: Reply under an answer → quote, words, sent, and the way back', async () => {
    test.setTimeout(120_000)
    const { page, transcript } = await open()
    const chat = await openChat(page)
    const rules = turnAt(chat, 3)
    await rules.scrollIntoViewIfNeeded()
    await rules.hover()
    await shot(page, 'd1-foot')
    if (BEFORE) return
    const box = chat.getByTestId('chat-composer')
    const card = chat.getByTestId('chat-reply-card')
    await box.fill('이건 너무 박해')
    await rules.hover()
    await rules.getByTestId('chat-reply').click()
    await expect(card).toContainText('취소 규칙은 세 줄이면 충분합니다. 하루 전까지: 전액 돌려줍니다.')
    await expect(box).toHaveValue('이건 너무 박해')
    await expect(box).toBeFocused()

    // ✕ takes the quote alone; the draft with its quote outlives another session and the terminal view
    await chat.getByTestId('chat-reply-remove').click()
    await expect(card).toHaveCount(0)
    await expect(box).toHaveValue('이건 너무 박해')
    await rules.hover()
    await rules.getByTestId('chat-reply').click()
    await page.locator(`[data-session-item="${OTHER}"]`).first().click()
    await page.locator(`[data-session-item="${AGENT}"]`).first().click()
    await expect(card).toHaveCount(1)
    await page.getByTestId('view-toggle-terminal').first().click()
    await expect(page.getByText('Your reply stays in Chat, with the answer it quotes.')).toBeVisible()
    expect(await termText(page, AGENT)).not.toContain('[Reply]')
    await page.getByTestId('view-toggle-chat').first().click()
    await expect(box).toHaveValue('이건 너무 박해')
    await expect(card).toHaveCount(1)
    await shot(page, 'd3-card-whole')

    await box.press('Enter')
    await expect(card).toHaveCount(0)
    await expect(box).toHaveValue('')
    await expect.poll(() => sentTo(transcript).length, { timeout: 15_000 }).toBe(4)
    const sent = sentTo(transcript).at(-1)!
    expect(sent).toMatch(/^\[Reply\] To your answer of [\d-]+ [\d:]+ \(UTC[+-]\d\d:\d\d\):\n> 취소 규칙은 세 줄이면 충분합니다\.\n> 하루 전까지: 전액 돌려줍니다\.\n/)
    expect(sent.endsWith('\n\n이건 너무 박해')).toBe(true)
    const mine = turnAt(chat, 6)
    await expect(mine.getByTestId('chat-reply-quote')).toHaveCount(1)
    await expect(mine.getByTestId('chat-user-text')).not.toContainText('[Reply]')
    await expect(chat.getByTestId('chat-sent-bubble')).toHaveCount(0)
    await expect(turnAt(chat, 7)).toBeVisible({ timeout: 15_000 })
    await shot(page, 'd4-sent-whole')
    await mine.getByTestId('chat-reply-quote').click()
    await expect(rules).toHaveAttribute('data-answer-found', '')
    await expect(rules).toBeInViewport()
})

test('T1121 Mac: words picked in an answer → Reply beside them', async () => {
    test.setTimeout(120_000)
    const { page, transcript } = await open()
    const chat = await openChat(page)
    const rules = turnAt(chat, 3)
    await rules.scrollIntoViewIfNeeded()
    const picked = await drag(page, rules, ' 절반만 돌려줍니다.')
    await shot(page, 'd2-part')
    if (BEFORE) return
    const beside = chat.getByTestId('chat-reply-selection')
    await expect(beside).toHaveText('Reply')
    const at = (await beside.boundingBox())!
    expect(at.x).toBeGreaterThan(picked.x + picked.width)
    expect(at.x).toBeLessThan(picked.x + picked.width + 40)
    expect(Math.abs(at.y + at.height / 2 - picked.y - picked.height / 2)).toBeLessThan(6)

    // more words after the pick: under the line, not over them
    const part = await drag(page, rules, '취소 규칙은')
    await expect(beside).toBeVisible()
    expect((await beside.boundingBox())!.y).toBeGreaterThanOrEqual(part.y + part.height - 1)
    // a pick over two turns, in the person's own words, or in the foot is no reply
    for (const [from, to] of [[turnAt(chat, 1), rules], [turnAt(chat, 2), turnAt(chat, 2)]] as const) {
        await from.evaluate((start, index) => {
            const end = start.closest('.chat-scroll')!.querySelector(`[data-turn-index="${index}"]`)!
            const texts = (host: Element): Text[] => { const all: Text[] = []; const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT); for (let node = walker.nextNode(); node; node = walker.nextNode()) all.push(node as Text); return all }
            window.getSelection()!.setBaseAndExtent(texts(start)[0], 0, texts(end)[0], 3)
        }, Number(await to.getAttribute('data-turn-index')))
        await page.waitForTimeout(500)
        await expect(beside).toHaveCount(0)
    }

    await drag(page, rules, ' 절반만 돌려줍니다.')
    await beside.click()
    await expect(beside).toHaveCount(0)
    const box = chat.getByTestId('chat-composer')
    await expect(box).toBeFocused()
    await page.keyboard.type('이건 너무 박해. 세 시간 전까지는 전액으로 바꿔줘')
    await expect(chat.getByTestId('chat-reply-card')).toContainText('절반만 돌려줍니다.')
    await shot(page, 'd3-card')
    await page.keyboard.press('Enter')
    await expect.poll(() => splitReply(sentTo(transcript).at(-1)!).reply?.quote, { timeout: 15_000 }).toBe('절반만 돌려줍니다.')
    await expect(turnAt(chat, 7)).toBeVisible({ timeout: 15_000 })
    await shot(page, 'd4-sent')

    // zoomed, the button still stands at the pick
    await box.focus()
    await page.evaluate(() => localStorage.setItem('chat-zoom', '1.5'))
    await page.reload()
    const zoomed = await openChat(page)
    const rulesAgain = turnAt(zoomed, 3)
    await rulesAgain.scrollIntoViewIfNeeded()
    const big = await drag(page, rulesAgain, ' 절반만 돌려줍니다.')
    const bigAt = (await zoomed.getByTestId('chat-reply-selection').boundingBox())!
    expect(bigAt.x).toBeGreaterThan(big.x + big.width)
    expect(bigAt.x).toBeLessThan(big.x + big.width + 40)
    expect(Math.abs(bigAt.y + bigAt.height / 2 - big.y - big.height / 2)).toBeLessThan(8)
})

test('T1121 Mac: commands, the queue and Stop keep the quote with its words', async () => {
    test.skip(BEFORE)
    test.setTimeout(120_000)
    const { page, transcript } = await open({ flags: '--work-ms 4000 --restore-on-esc --wrap-box' })
    const chat = await openChat(page)
    const box = chat.getByTestId('chat-composer')
    const card = chat.getByTestId('chat-reply-card')
    const reply = async (index: number): Promise<void> => {
        await turnAt(chat, index).scrollIntoViewIfNeeded()
        await turnAt(chat, index).hover()
        await turnAt(chat, index).getByTestId('chat-reply').click()
        await expect(card).toHaveCount(1)
    }
    const type = async (words: string): Promise<void> => {
        await box.fill(words)
        await page.waitForTimeout(500)
        await box.press('Escape')
        await box.press('Enter')
    }

    // a built-in command and a shell line would take the quote as their own: nothing goes
    await reply(3)
    for (const words of ['!ls', '/model opus']) {
        await type(words)
        await expect(chat.getByTestId('chat-composer-note')).toContainText('runs without a quote')
        await expect(box).toHaveValue(words)
        await expect(card).toHaveCount(1)
    }
    expect(sentTo(transcript)).toHaveLength(3)

    // Stop before the answer: the prompt comes back whole, quote and words
    await box.fill('멈출 말')
    await box.press('Enter')
    await expect(chat.getByTestId('chat-stop')).toBeVisible({ timeout: 10_000 })
    await expect.poll(() => sentTo(transcript).length, { timeout: 10_000 }).toBe(4)
    await chat.getByTestId('chat-stop').click()
    await expect(box).toHaveValue('멈출 말', { timeout: 10_000 })
    await expect(card).toContainText('취소 규칙은')

    // sent while the agent works: it waits as a bubble with its quote, and Edit brings both back
    await box.press('Enter')
    await expect.poll(() => sentTo(transcript).length, { timeout: 15_000 }).toBe(5)
    await reply(5)
    await box.fill('기다릴 말')
    await box.press('Enter')
    const queued = chat.getByTestId('chat-queued-item')
    await expect(queued.getByTestId('chat-reply-quote')).toContainText('알림은 두 번이면')
    await expect(queued).not.toContainText('[Reply]')
    await queued.getByTestId('chat-queued-edit').click()
    await expect(box).toHaveValue('기다릴 말')
    await expect(card).toContainText('알림은 두 번이면')
    await expect(chat.getByTestId('chat-working')).toHaveCount(0, { timeout: 15_000 })

    // a skill has to open a message of 3 lines at most: the quote is one line under it
    const before = sentTo(transcript).length
    await type('/eli5 하나\n둘\n셋')
    await expect(chat.getByTestId('chat-composer-note')).toContainText('/eli5 runs only from 3 lines')
    await expect(card).toHaveCount(1)
    expect(sentTo(transcript)).toHaveLength(before)
    await type('/eli5 쉽게')
    await expect.poll(() => sentTo(transcript).length, { timeout: 15_000 }).toBeGreaterThan(before)
    expect(sentTo(transcript).join('\n')).toMatch(/<command-args>쉽게\n\[Reply\] To your answer of [^\n]+: > 알림은 두 번이면 충분합니다\./)
    const last = chat.locator('[data-testid="chat-turn"][data-role="user"]').last()
    await expect(last.getByTestId('chat-reply-quote')).toContainText('알림은 두 번이면')
    await expect(last.getByTestId('chat-user-text')).toContainText('/eli5 쉽게')

    await expect(chat.getByTestId('chat-working')).toHaveCount(0, { timeout: 15_000 })
    await reply(5)
    await type('/eli5')
    await expect(last.getByTestId('chat-reply-quote')).toContainText('알림은 두 번이면', { timeout: 15_000 })
    await expect(last.getByTestId('chat-user-text')).toHaveText(/\/eli5$/)
    await expect(last).not.toContainText('[Reply]')
})

test('T1121 Mac: a quote of an answer not read yet goes there', async () => {
    test.skip(BEFORE)
    test.setTimeout(120_000)
    const talk = Array.from({ length: 260 }, (_, i) => (i % 2 ? `답 ${i} 입니다.` : `질문 ${i}`))
    talk[255] = '앞에서 「답 11 입니다.」 라고 했습니다.'
    const start = Math.floor((Date.now() - 3_600_000) / 1000) * 1000
    const early = new Date(start)
    talk.push(
        `[Reply] To your answer of ${early.toISOString().slice(0, 10)} 00:00:00 (UTC+00:00):\n> 답 13 입니다.\n\n아까 그 답`, '네.', '[Reply] To your answer:\n> 없던 답\n\n이건 없는 답', '네.',
        withReply({ at: new Date(start + 11 * 7_000).toISOString(), quote: '답 11 입니다.' }, '같은 말이 뒤에도 있는 답'), '네.'
    )
    const { page } = await open({ talk, start })
    const chat = await openChat(page)
    await expect(chat.getByTestId('chat-older-note')).toContainText('of 266')
    const quotes = chat.getByTestId('chat-reply-quote')
    await expect(quotes).toHaveCount(3)
    const found = chat.locator('[data-answer-found]')
    await quotes.nth(2).click()
    await expect(found).toContainText('답 11 입니다.', { timeout: 15_000 })
    await expect(found, 'not a later answer with the same words').not.toContainText('라고 했습니다')
    await expect(found).toBeInViewport()
    await quotes.nth(0).click()
    await expect(found.filter({ hasText: '답 13 입니다.' })).toHaveCount(1, { timeout: 15_000 })
    await quotes.nth(1).click()
    await expect(page.getByText('That answer is not in the part of this conversation')).toBeVisible()
})

test('T1121 Mac: a message refused after the person left the Chat and wrote on takes nothing of theirs', async () => {
    test.skip(BEFORE)
    test.setTimeout(120_000)
    const { app, page } = await open({ chat: { showQuickReplies: true, quickReplies: ['좋아요'] } })
    const chat = await openChat(page)
    const box = chat.getByTestId('chat-composer')
    const card = chat.getByTestId('chat-reply-card')
    await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('chat-send')
        ipcMain.handle('chat-send', () => new Promise((resolve) => setTimeout(() => resolve({ status: 'rejected', reason: 'not_running', message: 'Not now.' }), 4_000)))
    })
    const leaveAndWrite = async (words: string): Promise<void> => {
        await page.getByTestId('view-toggle-terminal').first().click()
        await page.waitForTimeout(300)
        await page.getByTestId('view-toggle-chat').first().click()
        await box.fill(words)
        await expect(card).toHaveCount(0)
    }
    await turnAt(chat, 3).hover()
    await turnAt(chat, 3).getByTestId('chat-reply').click()
    await box.fill('먼저 보낸 말')
    await box.press('Enter')
    await leaveAndWrite('나중에 쓴 말')
    await expect(box).toHaveValue('먼저 보낸 말\n나중에 쓴 말', { timeout: 10_000 })
    await expect(card).toContainText('취소 규칙은')

    await box.fill('')
    await chat.getByRole('button', { name: '좋아요' }).click()
    await leaveAndWrite('또 쓴 말')
    await expect(card).toContainText('취소 규칙은', { timeout: 10_000 })
    await expect(box).toHaveValue('또 쓴 말')
})

async function openPhone(app: ElectronApplication, port: number, theme: 'light' | 'dark'): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition('t1121-phone')
        jar.webRequest.onBeforeSendHeaders((details, callback) => callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
        const win = new BrowserWindow({ width: 344, height: 746, useContentSize: true, show: false, webPreferences: { partition: 't1121-phone', backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url: `http://127.0.0.1:${port}/`, owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 344, height: 746, deviceScaleFactor: 3, mobile: true })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.evaluate((value) => localStorage.setItem('phone-theme', value), theme)
    await phone.reload()
    return { phone, cdp }
}

async function tap(cdp: CDPSession, phone: Page, target: Locator): Promise<void> {
    const box = (await target.boundingBox())!
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await phone.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

for (const theme of ['dark', 'light'] as const) {
    test(`T1121 phone, ${theme}: Reply, a part picked by hand, and the way back`, async () => {
        test.setTimeout(120_000)
        const { app, transcript, port } = await open()
        const { phone, cdp } = await openPhone(app, await port(), theme)
        const row = phone.locator(`[data-testid="phone-session-row"][data-session-id="${AGENT}"]`)
        await expect(row).toBeVisible({ timeout: 15_000 })
        await tap(cdp, phone, row)
        const chat = phone.getByTestId('chat-view')
        const rules = turnAt(chat, 3)
        await expect(rules).toBeVisible({ timeout: 15_000 })
        await rules.locator('.chat-turn-foot').evaluate((foot) => foot.scrollIntoView({ block: 'center' }))
        await shot(phone, `p1-foot-${theme}`)
        if (BEFORE) return
        const foot = await rules.locator('.chat-turn-foot button').evaluateAll((buttons) => buttons.map((button) => { const box = button.getBoundingClientRect(); return { x: box.x, y: box.y + box.height / 2, w: box.width, h: box.height } }))
        expect(Math.max(...foot.map((b) => b.y)) - Math.min(...foot.map((b) => b.y)), JSON.stringify(foot)).toBeLessThan(2)
        for (const button of foot) {
            expect(button.w).toBeGreaterThanOrEqual(44)
            expect(button.h).toBeGreaterThanOrEqual(44)
            expect(button.x + button.w).toBeLessThanOrEqual(344)
        }
        const card = chat.getByTestId('chat-reply-card')
        const box = chat.getByTestId('chat-composer')
        await tap(cdp, phone, rules.getByTestId('chat-reply'))
        await expect(card).toContainText('취소 규칙은 세 줄이면')
        await phone.keyboard.type('이건 너무 박해. 세 시간 전까지는 전액으로 바꿔줘')
        await expect(box).toHaveValue('이건 너무 박해. 세 시간 전까지는 전액으로 바꿔줘')
        await shot(phone, `p2-card-${theme}`)
        // the ↓ button clears the box however tall it grew
        const jump = chat.getByTestId('chat-jump')
        if (await jump.count()) {
            const [a, b] = [(await jump.boundingBox())!, (await chat.locator('.chat-composer-card').boundingBox())!]
            expect(a.y + a.height).toBeLessThanOrEqual(b.y)
        }
        await tap(cdp, phone, chat.getByTestId('chat-send'))
        await expect.poll(() => splitReply(sentTo(transcript).at(-1)!).words, { timeout: 15_000 }).toBe('이건 너무 박해. 세 시간 전까지는 전액으로 바꿔줘')
        await expect(turnAt(chat, 7)).toBeVisible({ timeout: 15_000 })
        await shot(phone, `p3-sent-${theme}`)
        const quote = turnAt(chat, 6).getByTestId('chat-reply-quote')
        await quote.scrollIntoViewIfNeeded()
        await tap(cdp, phone, quote)
        await expect(rules).toHaveAttribute('data-answer-found', '')
        await expect(rules).toBeInViewport()
        await phone.screenshot(SHOTS ? { path: path.join(SHOTS, `p4-jump-${theme}-${LABEL}.png`) } : {})

        // Android's own handles make the selection; the button waits over the box, out of their way
        const part = chat.getByTestId('chat-reply-selection')
        await expect(part).toHaveCount(0)
        await rules.evaluate((host) => {
            const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
            for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent!.includes('절반만')) window.getSelection()!.setBaseAndExtent(node, 1, node, node.textContent!.length)
        })
        await expect(part).toHaveText('Reply to selection')
        const [button, composer] = [(await part.boundingBox())!, (await chat.locator('.chat-composer-card').boundingBox())!]
        expect(button.height).toBeGreaterThanOrEqual(44)
        expect(button.y + button.height).toBeLessThanOrEqual(composer.y)
        const talk = (await chat.getByTestId('chat-scroll').boundingBox())!
        expect(button.y, 'over none of the conversation').toBeGreaterThanOrEqual(talk.y + talk.height)
        await shot(phone, `p5-part-${theme}`)
        await tap(cdp, phone, part)
        await expect(card).toContainText('절반만 돌려줍니다.')
        await expect(card).not.toContainText('취소 규칙은')
        await expect(part).toHaveCount(0)
    })
}
