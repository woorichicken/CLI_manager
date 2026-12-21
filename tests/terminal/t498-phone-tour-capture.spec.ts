import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal } from './helpers'

/**
 * T498 — capture only (mobile-ux-1217): the phone page's flows at 390×844 touch (list, chat, long output, file panel,
 * composer with the keyboard, another session asking, drawer, question card, terminal, shell, settings, alerts, Board,
 * network off and back, several Macs), for a before/after review. Asserts nothing about the product; writes
 * `<label>-measures.json` (the header name's room, the notice after Terminal → Chat on a question, the offline mark in sight).
 * Opt-in: `MOBILE_UX_SHOTS=<dir>` (skipped otherwise). `MOBILE_UX_LABEL` prefixes the files (default `before`).
 */

const SHOTS = process.env.MOBILE_UX_SHOTS
const LABEL = process.env.MOBILE_UX_LABEL ?? 'before'
const OWNER = 'owner-mux@example.com'
const CHAT = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const AGENT_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const conv = (n: number): string => `00000000-0000-4000-8000-0000000a170${n}`
const LONG = 's-mux-long'
const ASK = 's-mux-ask'
const WORK = 's-mux-work'
const DONE = 's-mux-done'
const SHELL = 's-mux-shell'

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function openPhone(app: ElectronApplication, url: string, partition: string, owner: string | null): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        if (o.owner) {
            jar.webRequest.onBeforeSendHeaders((details, callback) => {
                callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner!, 'X-Forwarded-For': '100.101.102.103' } })
            })
        }
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition, owner })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function shot(page: Page, name: string): Promise<void> {
    fs.mkdirSync(SHOTS!, { recursive: true })
    await page.waitForTimeout(600)
    await page.screenshot({ path: path.join(SHOTS!, `${LABEL}-${name}.png`) })
}

const row = (id: string) => `[data-testid="phone-session-row"][data-session-id="${id}"]`

function seedLong(file: string): void {
    const at = (m: number) => new Date(Date.UTC(2026, 11, 16, 9, m)).toISOString()
    let n = 0
    const rec = (type: 'user' | 'assistant', content: unknown[], minute: number): string => {
        n++
        return JSON.stringify({ type, uuid: `mux-${n}`, parentUuid: n > 1 ? `mux-${n - 1}` : null, timestamp: at(minute), message: { role: type, ...(type === 'assistant' ? { model: 'claude-opus-5-5' } : {}), content } })
    }
    const log = Array.from({ length: 40 }, (_, i) => `  ✓ tests/unit/case-${String(i + 1).padStart(2, '0')}.spec.ts (${12 + i}ms)`).join('\n')
    const lines = [
        rec('user', [{ type: 'text', text: '결제 모듈 테스트 돌려 보고 실패한 거 고쳐줘' }], 1),
        rec('assistant', [{ type: 'text', text: '테스트부터 돌려 보겠습니다.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'pnpm vitest run tests/unit', description: 'Run unit tests' } }], 2),
        rec('user', [{ type: 'tool_result', tool_use_id: 't1', content: `${log}\n  ✗ tests/unit/refund.spec.ts > refund rounds half-up\n    expected 1050 to be 1051\n\n Test Files  1 failed | 40 passed (41)` }], 3),
        rec('assistant', [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'src/payments/refund.ts' } }], 4),
        rec('user', [{ type: 'tool_result', tool_use_id: 't2', content: 'export function refund(amount: number, rate: number) {\n  return Math.floor(amount * rate)\n}' }], 5),
        rec('assistant', [{ type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: 'src/payments/refund.ts', old_string: '  return Math.floor(amount * rate)', new_string: '  return Math.round(amount * rate)' } }], 6),
        rec('user', [{ type: 'tool_result', tool_use_id: 't3', content: 'The file src/payments/refund.ts has been updated.' }], 7),
        rec('assistant', [{ type: 'text', text: '`refund.ts` 의 내림을 반올림으로 바꿨고, 41개 테스트가 모두 통과합니다.\n\n| 파일 | 바꾼 것 | 결과 |\n|---|---|---|\n| src/payments/refund.ts | `Math.floor` → `Math.round` | 통과 |\n| tests/unit/refund.spec.ts | 그대로 | 통과 |\n\n```ts\nexport function refund(amount: number, rate: number) {\n  return Math.round(amount * rate)\n}\n```\n\n다음으로 환불 금액이 음수일 때 막는 검사도 넣을까요?' }], 8),
        rec('user', [{ type: 'text', text: '응 넣어줘. 그리고 PR 설명도 써줘' }], 20),
        rec('assistant', [{ type: 'text', text: '음수 검사를 넣었습니다. PR 설명 초안입니다:\n\n## 환불 금액 반올림\n- 내림 → 반올림 (1원 차이 버그)\n- 음수 금액은 `RangeError`\n\n검증: `pnpm vitest run tests/unit` 41/41.' }], 22)
    ]
    fs.writeFileSync(file, lines.join('\n') + '\n')
}

test('T498 capture: the phone page, flow by flow (390 touch)', async () => {
    test.skip(!SHOTS, 'MOBILE_UX_SHOTS not set')
    test.setTimeout(300_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-mux-'))
    tempDirs.push(home)
    const project = path.join(home, 'payments-api')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const tdir = path.join(claudeDir, 'projects', slug(project))
    fs.mkdirSync(tdir, { recursive: true })
    const longFile = path.join(tdir, `${conv(1)}.jsonl`)
    seedLong(longFile)
    const askFile = path.join(tdir, `${conv(2)}.jsonl`)
    fs.writeFileSync(askFile, '')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{
            id: 'ws-mux',
            name: 'payments-api',
            path: project,
            sessions: [
                { id: LONG, name: '환불 반올림 버그', cliSessionId: conv(1), cliToolName: 'claude', cliCommand: `node ${CHAT} --transcript ${longFile} --continue` },
                { id: ASK, name: '마이그레이션 실행', cliSessionId: conv(2), cliToolName: 'claude', cliCommand: `node ${CHAT} --transcript ${askFile}` },
                { id: WORK, name: '검색 인덱스 재구축', initialCommand: `node ${AGENT_MOCK} --box --work-ms 600000`, cliToolName: 'claude' },
                { id: DONE, name: '로그 정리', initialCommand: `node ${AGENT_MOCK} --box --work-ms 1500`, cliToolName: 'claude' },
                { id: SHELL, name: 'dev 서버' }
            ]
        }],
        {
            settings: {
                hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } },
                showSessionStatus: false,
                showHomeWorkspace: false,
                phone: { enabled: true, port: 0 }
            },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    await setMainWindowSeen(result, true)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port ?? 0
    for (const id of [LONG, ASK]) await expect.poll(async () => (await termText(page, id)).includes('Claude Code (mock)'), { timeout: 30_000 }).toBe(true)
    for (const id of [WORK, DONE]) await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain('❯')
    await page.locator(`[data-session-item="${SHELL}"]`).first().click()
    await writeToTerminal(page, SHELL, 'echo "vite v6 ready on http://localhost:5173"\r')
    await writeToTerminal(page, WORK, 'go\r')
    await writeToTerminal(page, DONE, 'go\r')

    // 00 pairing: a browser that is not the Mac's owner
    {
        const { phone } = await openPhone(app, `http://127.0.0.1:${port}/`, 'mux-stranger', null)
        await expect(phone.getByTestId('phone-pair')).toBeVisible({ timeout: 15_000 })
        await shot(phone, '00-pair')
        await phone.close()
    }

    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`, 'mux-phone', OWNER)
    const dismissDroplet = async (): Promise<void> => {
        if (await phone.getByTestId('phone-droplet-close').isVisible().catch(() => false)) await tap(cdp, phone, '[data-testid="phone-droplet-close"]')
    }
    const setHeight = (height: number) => cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    const measures: Record<string, unknown> = {}
    await expect(phone.locator(row(LONG))).toBeVisible({ timeout: 15_000 })
    await writeToTerminal(page, ASK, 'QUESTION\r')
    await phone.waitForTimeout(3500)
    await dismissDroplet()
    await shot(phone, '01-list')

    // 02 a session: the chat, read from the bottom
    await tap(cdp, phone, row(LONG))
    await expect(phone.getByTestId('chat-view')).toBeVisible({ timeout: 15_000 })
    await expect(phone.getByTestId('chat-turn').last()).toBeVisible({ timeout: 15_000 })
    await dismissDroplet()
    await shot(phone, '02-chat-bottom')
    measures.headerTitle = await phone.getByTestId('phone-session-title').evaluate((el) => ({ shown: el.clientWidth, needs: el.scrollWidth, text: el.textContent }))
    // P1 a mockup on today's screen (only with MOBILE_UX_MOCKUP=1): memo · find · related folded into one ⋯, the name gets the room
    if (process.env.MOBILE_UX_MOCKUP === '1') {
        await phone.addStyleTag({ content: '[data-testid="phone-memo-button"],[data-testid="phone-chat-find"],[data-testid="phone-related-button"]{display:none!important}' })
        await phone.evaluate(() => {
            const seg = document.querySelector('.phone-lens')!
            const more = document.createElement('button')
            more.className = 'phone-icon-button'
            more.textContent = '⋯'
            more.style.fontSize = '20px'
            seg.parentElement!.insertBefore(more, seg)
        })
        await shot(phone, 'P1-header-overflow-mockup')
        await phone.evaluate(() => {
            const more = Array.from(document.querySelectorAll('.phone-icon-button')).find((b) => b.textContent === '⋯')!
            const menu = document.createElement('div')
            menu.style.cssText = 'position:fixed;top:52px;right:96px;z-index:90;background:#1f2229;border:1px solid #333a46;border-radius:12px;padding:6px;min-width:190px;font-size:15px;color:#e6e8ee'
            menu.innerHTML = ['📝 Memo', '🔍 Find in chat', '🔗 Related sessions', '✏️ Rename'].map((t) => `<div style="padding:12px 12px">${t}</div>`).join('')
            more.after(menu)
        })
        await shot(phone, 'P2-header-overflow-menu-mockup')
        return
    }
    // 03 scrolled up: the tool work, the long test log
    await phone.getByTestId('chat-scroll').evaluate((el) => { el.scrollTop = 0 })
    await shot(phone, '03-chat-top')
    await tap(cdp, phone, '[data-testid="chat-work-block"] summary, [data-testid="chat-work-block"] button')
    await shot(phone, '04-chat-work-open')
    // 04b one tool's output (the 41-line test log)
    await tap(cdp, phone, '[data-testid="chat-tool"]')
    await shot(phone, '04b-tool-output')
    // 04c a file the agent read, in the file panel
    if (await phone.getByTestId('chat-tool-open').count()) {
        await phone.getByTestId('chat-tool-open').first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
        await tap(cdp, phone, '[data-testid="chat-tool-open"]')
        await expect(phone.getByTestId('phone-file-panel')).toBeVisible({ timeout: 10_000 })
        await shot(phone, '04c-file-panel')
        await tap(cdp, phone, '[data-testid="phone-file-close"]')
    }
    await phone.getByTestId('chat-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight })

    // 05 typing: the composer with the keyboard up (the visible height a phone keyboard leaves)
    await tap(cdp, phone, '[data-testid="chat-composer"]')
    await setHeight(470)
    await phone.keyboard.type('/')
    await shot(phone, '05-composer-slash-keyboard')
    await phone.getByTestId('chat-composer').fill('')
    await phone.keyboard.type('테스트 커버리지도 확인해줘')
    await shot(phone, '06-composer-typed-keyboard')
    await phone.getByTestId('chat-composer').fill('')
    await setHeight(844)
    await phone.getByTestId('chat-composer').blur()

    // 07 another session asks: the droplet over this chat, the ☰ badge
    await writeToTerminal(page, DONE, 'ASK\r')
    await expect(phone.getByTestId('phone-droplet')).toBeVisible({ timeout: 15_000 })
    await shot(phone, '07-other-session-asks')
    await dismissDroplet()

    // 08 the drawer over the session
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await shot(phone, '08-drawer')

    // 09 the question card
    await tap(cdp, phone, row(ASK))
    await expect(phone.getByTestId('chat-prompt-card')).toBeVisible({ timeout: 20_000 })
    await shot(phone, '09-question-card')

    // 10 the terminal lens, then back to Chat (the switch reads the terminal's box)
    await tap(cdp, phone, '[data-testid="phone-lens-terminal"]')
    await expect(phone.getByTestId('phone-terminal')).toBeVisible({ timeout: 15_000 })
    await shot(phone, '10-terminal')
    await tap(cdp, phone, '[data-testid="phone-lens-chat"]')
    await phone.waitForTimeout(1500)
    measures.toastAfterQuestionSwitch = await phone.getByTestId('draft-handoff-notice').textContent().catch(() => null)
    await shot(phone, '10b-back-to-chat-on-question')
    if (await phone.getByTestId('draft-handoff-notice').isVisible().catch(() => false)) await phone.waitForTimeout(6500)

    // 11 a shell session (no Chat)
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await tap(cdp, phone, row(SHELL))
    await shot(phone, '11-shell')

    // 12 the settings menu (this phone's chat settings) and 13 alerts
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await tap(cdp, phone, '[data-testid="phone-settings-button"]')
    await shot(phone, '12-settings-menu')
    await tap(cdp, phone, '[data-testid="phone-settings-button"]')
    await tap(cdp, phone, '[data-testid="phone-alerts-button"]')
    await shot(phone, '13-alerts-menu')
    await tap(cdp, phone, '[data-testid="phone-alerts-button"]')

    // 14 Board — from the list page itself
    await phone.goto(`http://127.0.0.1:${port}/`)
    await expect(phone.locator(row(LONG))).toBeVisible({ timeout: 15_000 })
    await dismissDroplet()
    await tap(cdp, phone, '[data-testid="phone-board-entry"]')
    await expect(phone.getByTestId('phone-board-panel')).toBeVisible({ timeout: 10_000 })
    await shot(phone, '14-board')
    await tap(cdp, phone, '[data-testid="phone-board-close"]')

    // 15 the network drops inside a session (the phone's own network, not the Mac)
    await tap(cdp, phone, row(LONG))
    await expect(phone.getByTestId('chat-view')).toBeVisible({ timeout: 15_000 })
    await dismissDroplet()
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await phone.waitForTimeout(9000)
    const offlineMark = phone.getByTestId('phone-header-offline')
    measures.offline = {
        marked: await offlineMark.count(),
        title: await phone.getByTestId('phone-session-title').evaluate((el) => ({ shown: el.clientWidth, needs: el.scrollWidth, text: el.textContent })),
        markInSight: await offlineMark.count() ? await offlineMark.evaluate((el) => {
            const box = el.getBoundingClientRect()
            const clip = (el.closest('[data-testid="phone-session-title"]') ?? el).getBoundingClientRect()
            const hit = document.elementFromPoint(box.left + Math.min(box.width, clip.width) / 2, box.top + box.height / 2)
            return box.left < clip.right - 4 && el.scrollWidth <= el.clientWidth + 1 && box.right <= window.innerWidth && hit !== null && el.contains(hit)
        }) : null
    }
    await shot(phone, '15-offline')
    // 15b the network is back
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await phone.waitForTimeout(6000)
    await shot(phone, '15b-back-online')
    // 16 several Macs: this one stops answering, the next in Settings › Phone › Mac order answers
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    const mini = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png) })
    await new Promise<void>((resolve) => mini.listen(0, '127.0.0.1', resolve))
    const miniPort = (mini.address() as { port: number }).port
    try {
        await page.evaluate((entries) => window.api.setPhoneMacOrder(entries), [
            { name: 'MacBook Pro', url: `http://127.0.0.1:${port}/`, enabled: true },
            { name: 'Mac mini', url: `http://localhost:${miniPort}/`, enabled: true }
        ])
        await phone.reload()
        await expect(phone.getByTestId('chat-view')).toBeVisible({ timeout: 15_000 })
        await phone.waitForTimeout(2000)
        await page.evaluate(() => window.api.setPhoneEnabled(false))
        await phone.waitForTimeout(9000)
        measures.fallbackBanner = await phone.getByTestId('phone-mac-fallback-banner').count()
        await shot(phone, '16-several-macs')
    } finally {
        mini.close()
    }
    fs.writeFileSync(path.join(SHOTS!, `${LABEL}-measures.json`), JSON.stringify(measures, null, 2))
})
