import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T239 — phone-gap-1202 (backlog «폰 Chat 찾기 버튼», the phone's pair of ⌘F — fb-1201 69b80649): a 🔍 in the phone's
 * session header (Chat only) opens the same find bar (ChatFind). The count, next and previous by a finger, close; the
 * buttons are finger-sized and are what a press there hits; the box is 16px (iOS zooms into anything smaller); with the
 * keyboard up (the page 416 high, as Chrome on a Galaxy) the bar and its box are still on screen. Closing does not raise
 * the keyboard (the message box is not focused on a touch screen).
 * App: CDP touch 390×844, scale 3, let in as the Mac's owner; a conversation longer than the phone's first page (20 turns),
 * so the bar also says «shown turns» — its widest.
 *
 * T239_SHOTS=<dir> + T239_LABEL save captures — the first one before any new selector, so the old code gives its «before».
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T239_LABEL ?? 'run'
const AGENT = 't239-claude'
const CONVERSATION = '00000000-0000-4000-8000-0000000c2390'
const OWNER = 'owner-t239@example.com'
const PORT = 47939
const PROMPTS = 30
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
/** «needle» in three of the turns on the phone's first page (the last 10 prompts): two answers and one question */
const NEEDLE_AT = { answers: [24, 27], questions: [29] }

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

function transcript(file: string, cwd: string): void {
    let counter = 0
    let parent: string | null = null
    const lines: string[] = []
    const record = (fields: Record<string, unknown>): void => {
        const uuid = `23900000-0000-4000-8000-${String(++counter).padStart(12, '0')}`
        lines.push(JSON.stringify({ uuid, parentUuid: parent, timestamp: new Date(Date.UTC(2026, 11, 2, 1, 0, counter)).toISOString(), sessionId: 's', cwd, ...fields }))
        parent = uuid
    }
    const usage = { input_tokens: 1, output_tokens: 1 }
    for (let n = 0; n < PROMPTS; n++) {
        const question = `Question ${n}: please look at part ${n}${NEEDLE_AT.questions.includes(n) ? ' and find the needle' : ''}.`
        record({ type: 'user', message: { role: 'user', content: question } })
        const text = [`Answer ${n}: part ${n} is fine${NEEDLE_AT.answers.includes(n) ? ', the needle is here' : ''}.`, '', ...Array.from({ length: 4 }, (_, row) => `- point ${row} of part ${n}`)].join('\n')
        record({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage } })
    }
    fs.writeFileSync(file, `${lines.join('\n')}\n`)
}

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T239_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

async function openPhone(app: ElectronApplication, url: string, partition: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition, owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await metrics(cdp, 844)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function metrics(cdp: CDPSession, height: number): Promise<void> {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
}

async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** On screen and what a press at its middle hits — toBeVisible passes for something drawn under another layer. */
async function reachable(page: Page, selector: string, minSize = 0): Promise<void> {
    const target = page.locator(selector).first()
    const box = (await target.boundingBox())!
    expect(box, selector).not.toBeNull()
    if (minSize) {
        expect(box.width, `${selector} width`).toBeGreaterThanOrEqual(minSize)
        expect(box.height, `${selector} height`).toBeGreaterThanOrEqual(minSize)
    }
    expect(await target.evaluate((el) => {
        const r = el.getBoundingClientRect()
        if (r.left < 0 || r.top < 0 || r.right > window.innerWidth || r.bottom > window.innerHeight) return false
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return hit === el || el.contains(hit)
    }), `${selector} on screen and pressable`).toBe(true)
}

test('T239 phone chat: 🔍 opens the find bar — count, next and previous by a finger, close; on screen with the keyboard up', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t239-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const file = path.join(claudeDir, 'projects', slug(project), `${CONVERSATION}.jsonl`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    transcript(file, project)
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t239', name: 'T239 project', path: project, sessions: [{ id: AGENT, name: 'T239 Claude', memo: 'a note, so the header carries its 📝 too', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${file} --continue` }] }],
        { settings: { phone: { enabled: true, port: PORT } }, env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_HOME: path.join(home, 'climanager') } }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await waitForBufferText(page, AGENT, 'Claude Code (mock)', 30_000)
    const state = await page.evaluate(() => window.api.getPhoneState())
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${state.port}/?session=${AGENT}&view=chat`, 't239')
    const view = phone.getByTestId('chat-view')
    await expect(view.locator('[data-testid="chat-turn"]')).toHaveCount(20, { timeout: 30_000 })
    await expect(view).toHaveAttribute('data-touch', 'true')
    await shot(phone, 'chat-390')

    // the 🔍 sits in the header, Chat only
    const open = phone.getByTestId('phone-chat-find')
    await expect(open).toBeVisible()
    await reachable(phone, '[data-testid="phone-chat-find"]')
    // with #251's Related button the Chat header holds memo · 🔍 · Related · Chat | Terminal: all inside 390, none on
    // another, and the name still has room (T247 measures the Terminal header, where the 🔍 is not)
    const header = await phone.evaluate(() => {
        const box = (sel: string) => {
            const el = document.querySelector(sel)
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { left: r.left, right: r.right }
        }
        return {
            title: box('[data-testid="phone-session-title"]'),
            buttons: ['[data-testid="phone-memo-button"]', '[data-testid="phone-chat-find"]', '[data-testid="phone-related-button"]', '.phone-lens'].map(box),
            width: window.innerWidth
        }
    })
    console.log(`[T239] chat header title width ${((header.title?.right ?? 0) - (header.title?.left ?? 0)).toFixed(1)}px`)
    const parts = [header.title, ...header.buttons].filter((b): b is { left: number; right: number } => b !== null)
    expect(parts.length, 'title, memo, 🔍, Related and the lens are all there').toBe(5)
    for (const b of parts) expect(b.right, 'inside the phone').toBeLessThanOrEqual(header.width + 0.5)
    const sorted = [...parts].sort((a, b) => a.left - b.left)
    for (let i = 1; i < sorted.length; i++) expect(sorted[i].left, 'no two side by side overlap').toBeGreaterThanOrEqual(sorted[i - 1].right - 0.5)
    expect(header.title!.right - header.title!.left, 'the name keeps room').toBeGreaterThanOrEqual(48)
    await tap(cdp, phone, '[data-testid="phone-chat-find"]')
    const bar = phone.getByTestId('chat-find')
    await expect(bar).toBeVisible()
    const input = phone.getByTestId('chat-find-input')
    await expect(input).toBeFocused()
    expect(await input.evaluate((el) => getComputedStyle(el).fontSize), 'no iOS zoom into the box').toBe('16px')
    await input.fill('needle')
    const count = phone.getByTestId('chat-find-count')
    await expect(count).toHaveText('1 / 3')
    await expect(phone.getByTestId('chat-find-partial')).toBeVisible()
    expect(await phone.evaluate(() => ((CSS as unknown as { highlights?: Map<string, { size: number }> }).highlights?.get('chat-find')?.size ?? 0))).toBe(3)
    // the whole bar on the phone's screen, its buttons a finger wide and not under anything
    const barBox = (await bar.boundingBox())!
    expect(barBox.x).toBeGreaterThanOrEqual(0)
    expect(barBox.x + barBox.width).toBeLessThanOrEqual(390)
    for (const id of ['chat-find-prev', 'chat-find-next', 'chat-find-close']) await reachable(phone, `[data-testid="${id}"]`, 44)
    await reachable(phone, '[data-testid="chat-find-input"]')
    await shot(phone, 'find-390')

    await tap(cdp, phone, '[data-testid="chat-find-next"]')
    await expect(count).toHaveText('2 / 3')
    await tap(cdp, phone, '[data-testid="chat-find-next"]')
    await expect(count).toHaveText('3 / 3')
    await tap(cdp, phone, '[data-testid="chat-find-next"]')
    await expect(count).toHaveText('1 / 3')
    await tap(cdp, phone, '[data-testid="chat-find-prev"]')
    await expect(count).toHaveText('3 / 3')
    // the current match is brought into the chat's view
    const inView = await phone.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>('[data-testid="chat-scroll"]')!.getBoundingClientRect()
        const turns = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="chat-turn"]')).filter((turn) => /Question 29/.test(turn.textContent ?? ''))
        const box = turns[0]?.getBoundingClientRect()
        return !!box && box.bottom > scroller.top && box.top < scroller.bottom
    })
    expect(inView, 'the third match (Question 29) is in view').toBe(true)

    // the keyboard up: the page 416 high (Chrome resizes it). The box and the buttons are still on screen and pressable
    await input.focus()
    await metrics(cdp, 416)
    await expect.poll(() => phone.evaluate(() => window.innerHeight)).toBe(416)
    for (const id of ['chat-find-input', 'chat-find-prev', 'chat-find-next', 'chat-find-close']) await reachable(phone, `[data-testid="${id}"]`)
    await shot(phone, 'find-keyboard-390')
    await metrics(cdp, 844)
    await expect.poll(() => phone.evaluate(() => window.innerHeight)).toBe(844)

    // close: the bar goes, the highlights go, and the message box does not take the keyboard
    await tap(cdp, phone, '[data-testid="chat-find-close"]')
    await expect(bar).toHaveCount(0)
    await phone.waitForTimeout(200)
    expect(await phone.evaluate(() => ((CSS as unknown as { highlights?: Map<string, { size: number }> }).highlights?.get('chat-find')?.size ?? 0))).toBe(0)
    expect(await phone.evaluate(() => document.activeElement?.tagName ?? ''), 'no keyboard raised on close').not.toBe('TEXTAREA')

    // a second open starts fresh and still finds; the Terminal tab has no 🔍
    await tap(cdp, phone, '[data-testid="phone-chat-find"]')
    await expect(bar).toBeVisible()
    await phone.getByTestId('chat-find-input').fill('point 3 of part 29')
    await expect(count).toHaveText('1 / 1')
    await tap(cdp, phone, '[data-testid="phone-lens-terminal"]')
    await expect(open).toHaveCount(0)
    await tap(cdp, phone, '[data-testid="phone-lens-chat"]')
    await expect(open).toBeVisible()
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll').toBe(true)
})
