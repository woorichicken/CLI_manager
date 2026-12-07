import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import zlib from 'zlib'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T292 — fb-1204 Chat, in the app (chat-mock as the agent).
 *
 *  - 62653864 «드래그 & 우클릭 살려내라!»: inline code in an answer's list is picked by a drag (and stays picked), and a
 *    right-click on it opens the terminal's menu — Copy, Open in Editor, Reveal in Finder (and Open as Link for an
 *    address). Before: Electron draws no menu, the right-click did nothing.
 *  - 1c521ddd «이미지 렌더링 되어서 바로 보였으면»: a picture attached from the chat shows in the bubble, and opens the
 *    lightbox; a file that is gone stays the «Attached image» chip.
 *  - 451d891a · 11352cec «에이전트끼리 대화 제외도»: «Agents» beside «Mine» hides what another session sent and the
 *    answer to it — one choice for every chat since fb-1205 (T325); Settings' Hide already hides them, so the chip is not
 *    offered then.
 *  - 4a695796 «submit 이 안된 상태에서 질문이 끝남»: two questions as 2.1.336 draws them (FORM2) — each a card, then the
 *    Submit tab, which has no question line and no key hint: a card too, and its Submit answers submits.
 * T292_SHOTS=<folder> keeps `<folder>/<report id8>/<T292_LABEL or after>.png` before the checks.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const id = (n: number): string => `00000000-0000-4000-8000-0000000d292${n}`
const at = (n: number): string => new Date(Date.UTC(2026, 11, 4, 1, 0, n)).toISOString()
/** a 240×140 PNG (a reviewer can see it in the capture): blue, with a red band across the middle */
const PNG_W = 240
const PNG = ((): Buffer => {
    const w = PNG_W, h = 140
    const crc = (buf: Buffer): number => {
        let c = ~0
        for (const byte of buf) { c ^= byte; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) }
        return ~c >>> 0
    }
    const chunk = (type: string, data: Buffer): Buffer => {
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
        const out = Buffer.alloc(8 + data.length + 4)
        out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), 8 + data.length)
        return out
    }
    const header = Buffer.alloc(13)
    header.writeUInt32BE(w, 0); header.writeUInt32BE(h, 4); header[8] = 8; header[9] = 2
    const rows = Buffer.alloc((w * 3 + 1) * h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const at = y * (w * 3 + 1) + 1 + x * 3
        const band = y > 55 && y < 85
        rows[at] = band ? 220 : 40; rows[at + 1] = band ? 60 : 110; rows[at + 2] = band ? 60 : 220
    }
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
})()

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

const chat = (page: Page): Locator => page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible')

async function shot(page: Page, report: string, name = ''): Promise<void> {
    const dir = process.env.T292_SHOTS
    if (!dir) return
    fs.mkdirSync(path.join(dir, report), { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, report, `${process.env.T292_LABEL ?? 'after'}${name ? `-${name}` : ''}.png`) })
}

interface Setup { home: string; project: string; claudeDir: string; transcript: string }
function setup(name: string, n: number, entries: unknown[]): Setup {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), `climanager-t292-${name}-`))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${id(n)}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, entries.map((entry) => JSON.stringify(entry)).join('\n') + (entries.length ? '\n' : ''))
    return { home, project, claudeDir, transcript }
}
const user = (n: number, text: string) => ({ type: 'user', uuid: `00000000-0000-4000-8000-00000000000${n}`, timestamp: at(n), message: { role: 'user', content: text } })
const answer = (n: number, text: string) => ({ type: 'assistant', uuid: `00000000-0000-4000-8000-00000000000${n}`, timestamp: at(n), message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text }] } })

async function open(s: Setup, n: number, sessionName: string, extra: { env?: Record<string, string>; settings?: Record<string, unknown>; sessions?: { id: string; name: string }[] } = {}): Promise<Page> {
    const sessionId = `t292-${n}`
    result = await launchAppWithWorkspaces(
        [{ id: `w-t292-${n}`, name: 'T292 project', path: s.project, sessions: [
            { id: sessionId, name: sessionName, cliSessionId: id(n), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${s.transcript} --work-ms 300` },
            ...(extra.sessions ?? [])
        ] }],
        { ...(extra.settings ? { settings: extra.settings } : {}), env: { CLAUDE_CONFIG_DIR: s.claudeDir, CODEX_HOME: path.join(s.home, 'codex'), CLIMANAGER_HOME: path.join(s.home, 'clim'), ...(extra.env ?? {}) } }
    )
    await resizeMainWindow(result.app, 1280, 800)
    await waitForBufferText(result.page, sessionId, 'Claude Code (mock)', 20_000)
    await result.page.getByText(sessionName, { exact: true }).first().click()
    await result.page.getByTestId('view-toggle-chat').click()
    await expect(chat(result.page).getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    return result.page
}

test('T292 62653864: inline code in a list is picked by a drag and has the right-click menu', async () => {
    test.setTimeout(150_000)
    const ANSWER = [
        '## Status',
        '',
        '- **Cards:** six cards are in `out/r4/` now. Check please.',
        '- **Push:** commits `0ac4c0a` and `34810f0` remain, see `www.example.com/docs` and `README.md` too.',
        '',
        'end of answer'
    ].join('\n')
    const s = setup('code', 1, [user(1, 'Status?'), answer(2, ANSWER)])
    fs.mkdirSync(path.join(s.project, 'out', 'r4'), { recursive: true })
    const page = await open(s, 1, 'T292 Code')
    const { app } = result!
    await app.evaluate(({ shell }) => {
        const calls: string[] = []
        ;(globalThis as unknown as { __calls: string[] }).__calls = calls
        shell.showItemInFolder = (fullPath: string) => { calls.push(`finder ${fullPath}`) }
        shell.openExternal = async (url: string) => { calls.push(`link ${url}`) }
    })
    const calls = () => app.evaluate(() => (globalThis as unknown as { __calls: string[] }).__calls)
    const reply = chat(page).locator('[data-testid="chat-turn"][data-role="assistant"]').last()
    await expect(reply).toContainText('end of answer', { timeout: 15_000 })
    const code = reply.locator('li code', { hasText: 'out/r4/' })
    await expect(code).toHaveCount(1)

    // a drag inside the code picks its words, and they stay picked (the chat re-reads every second). After the
    // message box took the keyboard (Composer's FOCUS_DELAY_MS after the view opens — that focus moves a selection)
    await page.waitForTimeout(1000)
    const box = (await code.boundingBox())!
    await page.mouse.move(box.x + 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('out/r4/')
    await page.waitForTimeout(1500)
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('out/r4/')

    // right-click on the picked words: the terminal's menu, with Copy
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' })
    const menu = page.getByTestId('chat-context-menu')
    await expect.soft(menu).toBeVisible({ timeout: 3_000 })
    await shot(page, '62653864')
    await expect(menu).toBeVisible()
    // words picked in an answer also get «Comment in chat» (fb-1205b 20c1c93b)
    await expect(menu.getByRole('menuitem')).toHaveText(['Copy', 'Comment in chat', 'Open in Editor', 'Reveal in Finder'])
    const before = await app.evaluate(({ clipboard }) => clipboard.readText())
    try {
        await menu.getByTestId('chat-menu-copy').click()
        await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('out/r4/')
    } finally {
        await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), before)
    }
    await expect(menu).toHaveCount(0)

    // nothing picked: the inline code under the pointer; Reveal in Finder takes it from the session's folder
    await page.mouse.click(10, 300)
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
    await code.click({ button: 'right' })
    await expect(menu).toBeVisible()
    await menu.getByTestId('chat-menu-finder').click()
    await expect.poll(async () => (await calls()).some((call) => /^finder \/.*\/project\/out\/r4\/?$/.test(call))).toBe(true)
    // an address in backticks: Open as Link too
    await reply.locator('li code', { hasText: 'www.example.com/docs' }).click({ button: 'right' })
    await expect(menu.getByTestId('chat-menu-link')).toBeVisible()
    await menu.getByTestId('chat-menu-link').click()
    await expect.poll(calls).toContain('link https://www.example.com/docs')
    // a file name is not an address (`.md` is a country's domain too): no Open as Link
    const readme = reply.locator('li code', { hasText: 'README.md' })
    await readme.click({ button: 'right' })
    await expect(menu).toBeVisible()
    await expect(menu.getByTestId('chat-menu-copy')).toBeVisible()
    await expect(menu.getByTestId('chat-menu-link')).toHaveCount(0)
    await page.keyboard.press('Escape')
    // words picked earlier elsewhere: a right-click on other inline code copies that code, not the old pick
    await code.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        window.getSelection()?.removeAllRanges()
        window.getSelection()?.addRange(range)
    })
    await readme.click({ button: 'right' })
    await expect(menu).toBeVisible()
    const kept = await app.evaluate(({ clipboard }) => clipboard.readText())
    try {
        await menu.getByTestId('chat-menu-copy').click()
        await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('README.md')
    } finally {
        await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), kept)
    }
    // Esc closes it; plain words with nothing picked open no menu
    await code.click({ button: 'right' })
    await expect(menu).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await reply.getByText('end of answer').click({ button: 'right' })
    await page.waitForTimeout(300)
    await expect(menu).toHaveCount(0)
})

test('T292 1c521ddd: a picture attached from the chat shows in the bubble and opens the lightbox', async () => {
    test.setTimeout(150_000)
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t292-tmp-'))
    const day = path.join(tmp, 'climanager-chat', '2026-12-04')
    fs.mkdirSync(day, { recursive: true })
    const picture = path.join(day, '1764800000000-a1b2c3d4.png')
    fs.writeFileSync(picture, PNG)
    const gone = path.join(day, '1764800000001-deadbeef.png')
    const s = setup('image', 2, [user(1, `@${picture} why does this keep failing`), answer(2, 'Looking at it.'), user(3, `@${gone} and this one`), answer(4, 'That file is gone.')])
    // os.tmpdir() in the app: the attachments folder is under the test's own
    const page = await open(s, 2, 'T292 Image', { env: { TMPDIR: `${tmp}/` } })
    const bubble = (words: string) => chat(page).locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: words })
    await expect(bubble('why does this keep failing')).toHaveCount(1, { timeout: 15_000 })
    const thumb = bubble('why does this keep failing').getByTestId('chat-attachment-image')
    await expect.soft(thumb).toBeVisible({ timeout: 10_000 })
    await shot(page, '1c521ddd')
    await expect(thumb).toBeVisible()
    await expect.poll(() => thumb.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(PNG_W)
    expect((await thumb.locator('img').boundingBox())!.width).toBeGreaterThan(100)
    await expect(bubble('why does this keep failing').getByTestId('chat-attachment-chip')).toHaveCount(0)
    // a file that is gone: the chip, as before
    await expect(bubble('and this one').getByTestId('chat-attachment-chip')).toBeVisible()
    await expect(bubble('and this one').getByTestId('chat-attachment-image')).toHaveCount(0)
    // the thumbnail opens the lightbox
    await thumb.click()
    const lightbox = page.getByTestId('chat-lightbox')
    await expect(lightbox).toBeVisible()
    await expect.poll(() => lightbox.locator('img').first().evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(PNG_W)
    await page.keyboard.press('Escape')
    await expect(lightbox).toHaveCount(0)
})

test('T292 451d891a · 11352cec: «Agents» hides what other sessions sent and the answers, one choice for every chat', async () => {
    test.setTimeout(150_000)
    const s = setup('agents', 3, [])
    const page = await open(s, 3, 'T292 Worker', { settings: { controlApi: { enabled: true, port: 0 } }, sessions: [{ id: 't292-lead', name: 'T292 Lead' }] })
    const discoveryPath = path.join(s.home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
    const composer = chat(page).getByTestId('chat-composer')
    // no other session wrote here yet: no chip
    await composer.fill('first from me')
    await composer.press('Enter')
    await waitForBufferText(page, 't292-3', 'ANSWER[1]: first from me', 10_000)
    await expect(chat(page).getByTestId('chat-only-mine')).toBeVisible()
    await expect(chat(page).getByTestId('chat-hide-agents')).toHaveCount(0)
    const res = await fetch(`${discovery.url}/v1/sessions/t292-3/input`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't292', 'X-Caller-Session': 't292-lead' },
        body: JSON.stringify({ text: '[Lead] status please' })
    })
    expect(res.status).toBe(200)
    await waitForBufferText(page, 't292-3', 'Echo: [Lead] status please', 15_000)
    const bubble = (words: string) => chat(page).locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: words })
    const answerTo = (words: string) => chat(page).locator('[data-testid="chat-turn"][data-role="assistant"]').filter({ hasText: `Echo: ${words}` })
    await expect(bubble('[Lead] status please')).toHaveCount(1, { timeout: 10_000 })
    const chip = chat(page).getByTestId('chat-hide-agents')
    await expect.soft(chip).toBeVisible({ timeout: 5_000 })
    await shot(page, '451d891a')
    await expect(chip).toHaveAttribute('aria-pressed', 'false')
    await chip.click()
    await expect(chip).toHaveAttribute('aria-pressed', 'true')
    await expect(bubble('[Lead] status please')).toHaveCount(0)
    await expect(answerTo('[Lead] status please')).toHaveCount(0)
    // the person's own and its answer stay
    await expect(bubble('first from me')).toHaveCount(1)
    await expect(answerTo('first from me')).toHaveCount(1)
    await shot(page, '451d891a', 'hidden')
    // another session shown and back here: still on — one choice for every chat (a2ac84b9, fb-1205 T325); off shows them again
    await page.getByText('T292 Lead', { exact: true }).first().click()
    await page.getByText('T292 Worker', { exact: true }).first().click()
    await expect(chip).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 })
    await expect(answerTo('[Lead] status please')).toHaveCount(0)
    await chip.click()
    await expect(bubble('[Lead] status please')).toHaveCount(1, { timeout: 10_000 })
    await expect(answerTo('[Lead] status please')).toHaveCount(1)
})

test('T292 4a695796: the 2.1.336 Submit tab (no question, no key hint) is a card that submits', async () => {
    test.setTimeout(150_000)
    const s = setup('form', 4, [])
    const page = await open(s, 4, 'T292 Form')
    const composer = chat(page).getByTestId('chat-composer')
    await composer.fill('FORM2')
    await composer.press('Enter')
    await waitForBufferText(page, 't292-4', 'Tab/Arrow keys to navigate', 15_000)
    const card = chat(page).getByTestId('chat-prompt-card')
    await expect(card).toBeVisible({ timeout: 10_000 })
    await expect(card.getByTestId('chat-prompt-question')).toHaveText('이름표를 어떤 모양으로 만들까요?')
    await card.getByTestId('chat-prompt-option').nth(1).click()
    await expect(card.getByTestId('chat-prompt-question')).toHaveText('이름표를 어디까지 붙일까요?', { timeout: 10_000 })
    await card.getByTestId('chat-prompt-option').nth(1).click()
    // the Submit tab: before, no card here and the answers stayed unsubmitted
    await waitForBufferText(page, 't292-4', 'Submit answers', 10_000)
    await expect.soft(card).toBeVisible({ timeout: 5_000 })
    await shot(page, '4a695796')
    await expect(card).toHaveAttribute('data-kind', 'review')
    await expect(card.getByTestId('chat-prompt-question')).toHaveText('Ready to submit your answers?')
    await expect(card).toContainText('이름표를 어떤 모양으로 만들까요? → 종이 꼬리표')
    await expect(card).toContainText('이름표를 어디까지 붙일까요? → 새 화분만')
    await card.getByTestId('chat-prompt-option').filter({ hasText: 'Submit answers' }).click()
    await waitForBufferText(page, 't292-4', 'CHOSE: submit2 종이 꼬리표; 새 화분만', 10_000)
    await expect(card).toHaveCount(0, { timeout: 10_000 })
})

const OWNER = 'owner-t292@example.com'
const PHONE_PORT = 47992

/** a 390×844 phone let in as `tailscale serve` does (owner), or a device paired with a code (no owner header) */
async function openPhone(app: ElectronApplication, url: string, partition: string, owner: boolean): Promise<Page> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        if (o.owner) {
            jar.webRequest.onBeforeSendHeaders((details, callback) => {
                callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
            })
        }
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition, owner: owner ? OWNER : '' })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    return phone
}

test('T292 1c521ddd · 451d891a on the phone: a device that types sees the picture and the «Agents» icon, a view-only one keeps the chip', async () => {
    test.setTimeout(180_000)
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t292-tmp-'))
    const day = path.join(tmp, 'climanager-chat', '2026-12-04')
    fs.mkdirSync(day, { recursive: true })
    const picture = path.join(day, '1764800000000-a1b2c3d4.png')
    fs.writeFileSync(picture, PNG)
    const s = setup('phone', 5, [user(1, `@${picture} why does this keep failing`), answer(2, 'Looking at it.')])
    const statusFile = path.join(s.home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const page = await open(s, 5, 'T292 Phone', {
        env: { TMPDIR: `${tmp}/`, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile },
        settings: { phone: { enabled: true, port: PHONE_PORT }, controlApi: { enabled: true, port: 0 } },
        sessions: [{ id: 't292-lead', name: 'T292 Lead' }]
    })
    const { app } = result!
    const state = await page.evaluate(() => window.api.getPhoneState())
    const base = `http://127.0.0.1:${state.port}`
    const ref = encodeURIComponent(`attachment:${picture}`)

    const phone = await openPhone(app, `${base}/?session=t292-5&view=chat`, 't292-owner', true)
    // a touch screen, as a phone is (the page reads `pointer: coarse` when it loads)
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    expect(await phone.evaluate(() => window.matchMedia('(pointer: coarse)').matches)).toBe(true)
    const bubble = phone.locator('[data-testid="chat-view"][data-session-id="t292-5"] [data-testid="chat-turn"][data-role="user"]').filter({ hasText: 'why does this keep failing' })
    await expect(bubble).toHaveCount(1, { timeout: 20_000 })
    const thumb = bubble.getByTestId('chat-attachment-image')
    await expect(thumb).toBeVisible({ timeout: 10_000 })
    await expect.poll(() => thumb.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(PNG_W)
    const box = (await thumb.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    if (process.env.T292_SHOTS) {
        fs.mkdirSync(path.join(process.env.T292_SHOTS, '1c521ddd'), { recursive: true })
        await phone.screenshot({ path: path.join(process.env.T292_SHOTS, '1c521ddd', `${process.env.T292_LABEL ?? 'after'}-390.png`) })
    }

    // 451d891a on the phone: another session writes here — «Agents» shows as an icon (named, no words), inside 390, and hides it
    const discoveryPath = path.join(s.home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
    const sent = await fetch(`${discovery.url}/v1/sessions/t292-5/input`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't292', 'X-Caller-Session': 't292-lead' },
        body: JSON.stringify({ text: '[Lead] phone check' })
    })
    expect(sent.status).toBe(200)
    const phoneChat = phone.locator('[data-testid="chat-view"][data-session-id="t292-5"]')
    const leadBubble = phoneChat.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: '[Lead] phone check' })
    await expect(leadBubble).toHaveCount(1, { timeout: 20_000 })
    const agents = phoneChat.getByTestId('chat-hide-agents')
    await expect(agents).toBeVisible({ timeout: 10_000 })
    await expect(agents).toHaveAttribute('aria-label', 'Agents')
    expect((await agents.innerText()).trim()).toBe('')
    const chipBox = (await agents.boundingBox())!
    expect(chipBox.x + chipBox.width).toBeLessThanOrEqual(390)
    if (process.env.T292_SHOTS) await phone.screenshot({ path: path.join(process.env.T292_SHOTS, '451d891a', `${process.env.T292_LABEL ?? 'after'}-390.png`) })
    // the row under the message box: none on top of another (the model chip included), and a chip past the card's
    // edge only when the row scrolls to it (f5f1634e, T318 — it scrolls rather than squeezing chips together)
    const clash = await phoneChat.locator('.chat-composer-card').evaluate((card) => {
        const edge = card.getBoundingClientRect()
        const row = card.querySelector<HTMLElement>('.chat-composer-status')
        const scrolls = row !== null && row.scrollWidth > row.clientWidth
        const chips = Array.from(card.querySelectorAll<HTMLElement>('.chat-meta-chip, .chat-chip, [data-testid="chat-model-chip"], [data-testid="chat-model-picker"]'))
            .map((el) => ({ name: el.getAttribute('data-testid') ?? el.className, box: el.getBoundingClientRect() }))
            .filter((c) => c.box.width > 0 && c.box.height > 0)
        const out = scrolls ? [] : chips.filter((c) => c.box.left < edge.left - 1 || c.box.right > edge.right + 1).map((c) => `outside: ${c.name}`)
        const meets = (a: DOMRect, b: DOMRect): boolean => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1
        const holds = (a: DOMRect, b: DOMRect): boolean => a.left <= b.left + 1 && a.right >= b.right - 1 && a.top <= b.top + 1 && a.bottom >= b.bottom - 1
        for (let i = 0; i < chips.length; i++) for (let j = i + 1; j < chips.length; j++) {
            const a = chips[i].box, b = chips[j].box
            // one chip drawn inside another (a picker inside its chip) is not a clash
            if (meets(a, b) && !holds(a, b) && !holds(b, a)) out.push(`overlap: ${chips[i].name} × ${chips[j].name}`)
        }
        return out
    })
    expect(clash).toEqual([])
    const at = (await agents.boundingBox())!
    const point = { x: at.x + at.width / 2, y: at.y + at.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(agents).toHaveAttribute('aria-pressed', 'true')
    await expect(leadBubble).toHaveCount(0)
    await expect(phoneChat.locator('[data-testid="chat-turn"][data-role="user"]').filter({ hasText: 'why does this keep failing' })).toHaveCount(1)

    // a view-only device: the chip, and main gives it no picture for the ref
    await page.locator('[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-phone').click()
    await page.getByTestId('phone-pair-watch').click()
    const watchCode = (await page.getByTestId('phone-pair-code-mac').textContent())!.replace(/\D/g, '')
    const watch = await openPhone(app, `${base}/`, 't292-watch', false)
    await watch.getByTestId('phone-pair-code').fill(watchCode)
    await watch.getByTestId('phone-pair-submit').click()
    expect(await watch.evaluate(async () => (await (await fetch('/api/phone/me')).json()).role)).toBe('watch')
    expect(await watch.evaluate(async (r) => (await (await fetch(`/api/phone/chat/t292-5/image?ref=${r}`)).json()).image, ref)).toBeNull()
    await watch.goto(`${base}/?session=t292-5&view=chat`)
    const watched = watch.locator('[data-testid="chat-view"][data-session-id="t292-5"] [data-testid="chat-turn"][data-role="user"]').filter({ hasText: 'why does this keep failing' })
    await expect(watched.getByTestId('chat-attachment-chip')).toBeVisible({ timeout: 20_000 })
    await expect(watched.getByTestId('chat-attachment-image')).toHaveCount(0)
})
