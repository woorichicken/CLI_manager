import { test, expect, type CDPSession, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T263 — the phone's thread chips in the app (phone gap ③). CDP touch 390×844, scale 3, let in as the Mac's owner.
 *
 *  The parent runs chat-mock on 30 question/answer pairs; a reply thread (an `opened` relation anchored to answer 25)
 *  runs chat-mock too. The Mac never opens the parent's Chat, so only the phone's own subscription drives the chip.
 *   - The phone's parent Chat shows the chip («Open 1 thread») under answer 25 (none under the others), its dot idle, a finger tall.
 *   - Tapping it shows the thread's own Chat (pushed: the address names the child), no pane beside it.
 *   - The phone's Back is the parent Chat again, scrolled where it was.
 *   - The child is asked a question on the Mac: the parent's chip turns to waiting (amber) without a reload — the
 *     change came over the chat socket.
 *   - A view-only device sees the chip too, and a tap opens the thread to read.
 *   - The phone page in a mouse window (no touch): the same chip opens the thread's session, never the Mac's pane.
 *
 * T263_SHOTS=<dir> + T263_LABEL save captures before the checks; T263_BEFORE=1 only takes the parent Chat (the old
 * build — the review's «before»: no chip).
 */

const BEFORE = process.env.T263_BEFORE === '1'
const LABEL = process.env.T263_LABEL ?? 'run'
const OWNER = 'owner-t263@example.com'
const PORT = 47963
const PARENT = 't263-parent-4000-8000-000000000001'
const CHILD = 't263-child-0-4000-8000-000000000002'
const PARENT_ID = '00000000-0000-4000-8000-00000000e263'
const CHILD_ID = '00000000-0000-4000-8000-00000000c263'
const PAIRS = 30
const ANCHOR_PAIR = 25
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

/** `PAIRS` question/answer pairs; returns the anchored answer's timestamp */
function writeTranscript(file: string): string {
    const entries: unknown[] = []
    let n = 0
    const ts = (): string => new Date(Date.UTC(2026, 11, 3, 1, 0, 0) + n++ * 1000).toISOString()
    const uuid = (): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    let anchorTs = ''
    for (let pair = 1; pair <= PAIRS; pair++) {
        entries.push({ type: 'user', uuid: uuid(), timestamp: ts(), message: { role: 'user', content: `Question ${pair}, please.` } })
        const at = ts()
        if (pair === ANCHOR_PAIR) anchorTs = at
        const text = `Answer ${pair}: ${Array.from({ length: 4 }, (_, line) => `Line ${line + 1} of answer ${pair}.`).join('\n\n')}`
        entries.push({ type: 'assistant', uuid: uuid(), timestamp: at, message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text }] } })
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
    return anchorTs
}

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) {
        const done = result
        result = null
        const closed = await Promise.race([closeApp(done).then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000))])
        if (!closed) {
            done.app.process().kill('SIGKILL')
            fs.rmSync(done.userDataDir, { recursive: true, force: true })
        }
    }
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T263_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

/** a 390×844 phone let in as `tailscale serve` does; `touch: false` is the phone page in a mouse window */
async function openPhone(app: ElectronApplication, url: string, partition: string, owner = true, touch = true): Promise<{ phone: Page; cdp: CDPSession }> {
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
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: touch, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    if (touch) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

/** a short CDP touch on the middle of the element — a finger, not a mouse */
async function tap(cdp: CDPSession, page: Page, target: Locator): Promise<void> {
    const box = await target.first().boundingBox()
    expect(box).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function launch(): Promise<{ app: ElectronApplication; page: Page; base: string }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t263-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const parentFile = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${PARENT_ID}.jsonl`)
    const childFile = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CHILD_ID}.jsonl`)
    const anchorTs = writeTranscript(parentFile)
    fs.copyFileSync(path.join(__dirname, 'fixtures/transcripts/claude/tools.jsonl'), childFile)
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t263', name: 'T263 project', path: project, sessions: [
            { id: PARENT, name: 'T263 Lead', cliSessionId: PARENT_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${parentFile} --work-ms 300` },
            { id: CHILD, name: 'T263 Lead · thread', cliSessionId: CHILD_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${childFile} --work-ms 300` }
        ] }],
        {
            settings: { phone: { enabled: true, port: PORT } },
            config: { sessionRelations: [{ from: PARENT, to: CHILD, kind: 'opened', at: Date.now() - 1000, anchor: { turnTs: anchorTs } }] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, PARENT, 'Claude Code (mock)', 20_000)
    await waitForBufferText(page, CHILD, 'Claude Code (mock)', 20_000)
    const state = await page.evaluate(() => window.api.getPhoneState())
    return { app, page, base: `http://127.0.0.1:${state.port}` }
}

const phoneChat = (phone: Page, id: string): Locator => phone.locator(`[data-testid="chat-view"][data-session-id="${id}"]`)
const answer = (phone: Page, id: string, n: number): Locator =>
    phoneChat(phone, id).locator('[data-testid="chat-turn"][data-role="assistant"]').filter({ hasText: `Answer ${n}:` })

test('T263 the phone: a chip under the reply, a tap to the thread\'s Chat, Back to the parent where it was, the dot follows', async () => {
    test.setTimeout(180_000)
    const { app, page, base } = await launch()
    const { phone, cdp } = await openPhone(app, `${base}/?session=${PARENT}&view=chat`, 't263-phone')
    const parent = phoneChat(phone, PARENT)
    await expect(answer(phone, PARENT, PAIRS)).toBeVisible({ timeout: 20_000 })
    const anchored = answer(phone, PARENT, ANCHOR_PAIR)
    await anchored.scrollIntoViewIfNeeded()
    await shot(phone, 'A-parent-chat-390')
    if (BEFORE) return

    const chip = anchored.getByTestId('chat-thread-chip')
    await expect(chip).toBeVisible({ timeout: 10_000 })
    // the Mac's words: one thread, its replies counted (none since the fork)
    await expect(chip).toHaveAttribute('aria-label', 'Open 1 thread')
    await expect(chip).toContainText('No replies yet')
    await expect(chip.getByTestId('chat-thread-status-dot')).toHaveAttribute('data-status', 'idle')
    // one chip, under the anchored answer only
    await expect(parent.getByTestId('chat-thread-chip')).toHaveCount(1)
    // a finger tall, inside 390
    const box = (await chip.boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)

    // where the parent is scrolled, to come back to
    await chip.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await phone.waitForTimeout(400)
    const scroller = parent.getByTestId('chat-scroll')
    const before = await scroller.evaluate((el) => el.scrollTop)
    const atBottom = await scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
    expect(atBottom, 'the anchored answer is not at the end: Back has a place to return to').toBeGreaterThan(100)

    await tap(cdp, phone, chip)
    await expect(phoneChat(phone, CHILD)).toBeVisible({ timeout: 10_000 })
    expect(new URL(phone.url()).searchParams.get('session')).toBe(CHILD)
    expect(new URL(phone.url()).searchParams.get('view')).toBe('chat')
    await expect(phoneChat(phone, CHILD).locator('[data-testid="chat-turn"][data-role="assistant"]').last()).toBeVisible({ timeout: 15_000 })
    // the phone is one screen: no pane beside a chat
    await expect(phone.getByTestId('chat-thread-panel')).toHaveCount(0)
    // a thread grows no threads of its own (T201)
    await expect(phoneChat(phone, CHILD).getByTestId('chat-fork')).toHaveCount(0)
    await shot(phone, 'B-thread-chat-390')

    await phone.goBack()
    await expect(phoneChat(phone, PARENT)).toBeVisible({ timeout: 10_000 })
    expect(new URL(phone.url()).searchParams.get('session')).toBe(PARENT)
    await expect(answer(phone, PARENT, ANCHOR_PAIR).getByTestId('chat-thread-chip')).toBeVisible({ timeout: 10_000 })
    await expect.poll(() => phoneChat(phone, PARENT).getByTestId('chat-scroll').evaluate((el) => el.scrollTop), { timeout: 5_000 }).toBeGreaterThanOrEqual(before - 2)
    expect(Math.abs((await phoneChat(phone, PARENT).getByTestId('chat-scroll').evaluate((el) => el.scrollTop)) - before), 'back where it was').toBeLessThanOrEqual(2)

    // the Mac asks the thread a question; nobody reloads the phone: the chat socket carries the change
    const sent = await page.evaluate((id) => window.api.sendChatMessage(id, 'ASK'), CHILD)
    expect(sent.status).not.toBe('rejected')
    const dot = answer(phone, PARENT, ANCHOR_PAIR).getByTestId('chat-thread-chip').getByTestId('chat-thread-status-dot')
    await expect(dot).toHaveAttribute('data-status', 'waiting', { timeout: 15_000 })
    await expect(answer(phone, PARENT, ANCHOR_PAIR).getByTestId('chat-thread-chip')).toContainText('waiting for you')
    expect(await dot.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(245, 158, 11)')
    await answer(phone, PARENT, ANCHOR_PAIR).getByTestId('chat-thread-chip').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await shot(phone, 'C-chip-waiting-390')
})

test('T263 a view-only device sees the chip and reads the thread; a mouse window opens the session, not a pane', async () => {
    test.setTimeout(180_000)
    const { app, page, base } = await launch()
    await page.locator('[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-phone').click()
    await page.getByTestId('phone-pair-watch').click()
    const watchCode = (await page.getByTestId('phone-pair-code-mac').textContent())!.replace(/\D/g, '')
    const { phone, cdp } = await openPhone(app, `${base}/`, 't263-watch', false)
    await phone.getByTestId('phone-pair-code').fill(watchCode)
    await phone.getByTestId('phone-pair-submit').click()
    expect(await phone.evaluate(async () => (await (await fetch('/api/phone/me')).json()).role)).toBe('watch')
    await phone.goto(`${base}/?session=${PARENT}&view=chat`)
    const chip = answer(phone, PARENT, ANCHOR_PAIR).getByTestId('chat-thread-chip')
    await expect(chip).toBeVisible({ timeout: 20_000 })
    await chip.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await shot(phone, 'D-watch-chip-390')
    await tap(cdp, phone, chip)
    await expect(phoneChat(phone, CHILD)).toBeVisible({ timeout: 10_000 })
    await expect(phoneChat(phone, CHILD).locator('[data-testid="chat-turn"][data-role="assistant"]').last()).toBeVisible({ timeout: 15_000 })
    // read only: nothing to type in
    await expect(phoneChat(phone, CHILD).locator('textarea')).toHaveCount(0)

    // the phone page with a mouse (pointer: fine): the chip still opens the thread's session, never the Mac's pane
    const mouse = await openPhone(app, `${base}/?session=${PARENT}&view=chat`, 't263-mouse', true, false)
    expect(await mouse.phone.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(false)
    const mouseChip = answer(mouse.phone, PARENT, ANCHOR_PAIR).getByTestId('chat-thread-chip')
    await expect(mouseChip).toBeVisible({ timeout: 20_000 })
    // the Mac's find button (T307) stays off the phone page even with a mouse: its header has its own 🔍
    await expect(mouse.phone.locator('[data-chat-find-open]')).toHaveCount(0)
    await mouseChip.click()
    await expect(phoneChat(mouse.phone, CHILD)).toBeVisible({ timeout: 10_000 })
    await expect(mouse.phone.getByTestId('chat-thread-panel')).toHaveCount(0)
    await mouse.phone.goBack()
    await expect(phoneChat(mouse.phone, PARENT)).toBeVisible({ timeout: 10_000 })
    await expect(mouse.phone.getByTestId('chat-thread-panel')).toHaveCount(0)
})
