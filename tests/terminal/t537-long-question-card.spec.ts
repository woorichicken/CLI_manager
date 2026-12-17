import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T537 — a long AskUserQuestion question as the Chat card, Mac and phone (PR #384 review, fb-1217-chat W4).
 *
 * The session's terminal shows a copy of a real Claude Code 2.1.351 screen (T536's 44-column capture: a 432-character
 * question behind «│» over 19 rows). The card names the whole question — before, «주세요?» — and stays usable where the
 * room is short: a 1280 window, a 700 window (a narrow pane), a 390 phone. The card fits the chat's width (nothing
 * runs off the side), and each option, scrolled to, is under the pointer — not under the question or the composer.
 * T537_SHOTS=<dir> + T537_LABEL save the three before the checks.
 */

const PROMPTS = path.join(REPO_ROOT, 'tests/terminal/fixtures/prompts')
const SHOW = path.join(REPO_ROOT, 'tests/terminal/fixtures/show-screen.cjs')
const TRANSCRIPTS = path.join(REPO_ROOT, 'tests/terminal/fixtures/transcripts')
const SESSION = 't537-claude'
const CONVERSATION = '00000000-0000-4000-8000-0000000c5370'
const OWNER = 'owner-t537@example.com'
const LABEL = process.env.T537_LABEL ?? 'after'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const ENDS = '아니면 할인 행사가 끝난 뒤로 미루는 것이 맞다고 보시는지 알려 주세요?'
const STARTS = '이번 배포 전에 마지막으로 확인하고 싶은 것이 있습니다.'

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result).catch(() => result?.app.process().kill('SIGKILL'))
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T537_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(dir, `${LABEL}-${name}.png`) })
}

async function launch(): Promise<LaunchResult> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t537-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CONVERSATION}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(TRANSCRIPTS, 'claude/tools.jsonl'), transcript)
    const screen = path.join(home, 'screen.txt')
    fs.writeFileSync(screen, fs.readFileSync(path.join(PROMPTS, 'claude-2.1.351-ask-long-44.txt'), 'utf8').replace(/\s+$/, ''))
    const bin = path.join(home, 'bin')
    fs.mkdirSync(bin)
    const claude = path.join(bin, 'claude')
    fs.writeFileSync(claude, `#!/bin/sh\nexec node '${SHOW}' '${screen}'\n`, { mode: 0o755 })
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t537', name: 'T537 project', path: project, sessions: [{ id: SESSION, name: 'T537 Claude', cliSessionId: CONVERSATION, cliToolName: 'claude', cliCommand: `'${claude}'` }] }],
        {
            settings: { showHomeWorkspace: false, phone: { enabled: true, port: 0 } },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    return result
}

type Fit = { overflow: number; options: Array<{ label: string; onTop: boolean; inView: boolean }> }

async function cardFits(scope: Page, root: string): Promise<Fit> {
    return scope.evaluate(async (selector) => {
        const card = document.querySelector(`${selector} [data-testid="chat-prompt-card"]`) as HTMLElement
        const view = card.closest('[data-testid="chat-view"]') as HTMLElement
        const overflow = Math.max(0, card.getBoundingClientRect().right - view.getBoundingClientRect().right, view.getBoundingClientRect().left - card.getBoundingClientRect().left, card.scrollWidth - card.clientWidth)
        const options: Fit['options'] = []
        for (const option of Array.from(card.querySelectorAll('[data-testid="chat-prompt-option"]')) as HTMLElement[]) {
            option.scrollIntoView({ block: 'center' })
            await new Promise((resolve) => setTimeout(resolve, 150))
            const box = option.getBoundingClientRect()
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
            options.push({ label: (option.textContent ?? '').trim(), onTop: hit !== null && option.contains(hit), inView: box.top >= 0 && box.bottom <= window.innerHeight })
        }
        return { overflow, options }
    }, root)
}

async function openPhone(app: ElectronApplication, url: string): Promise<Page> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't537-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return phone
}

test('T537 a 19-row question is the whole card question, and the card stays usable at 1280, 700 and on a 390 phone', async () => {
    test.setTimeout(180_000)
    const { app, page } = await launch()
    await resizeMainWindow(app, 1280, 800)
    await page.getByText('T537 Claude', { exact: true }).first().click()
    await waitForBufferText(page, SESSION, 'enter to select', 20_000)
    await page.getByTestId('view-toggle-chat').click()
    const mac = '[data-testid="chat-view"][data-session-id]:visible'
    const card = page.locator(mac).getByTestId('chat-prompt-card')
    await expect(card).toBeVisible({ timeout: 15_000 })
    await shot(page, 'mac-1280')
    const question = card.getByTestId('chat-prompt-question')
    await expect(question).toContainText(STARTS)
    await expect(question).toContainText(ENDS)
    await expect(card.getByTestId('chat-prompt-option')).toHaveCount(2)
    const wide = await cardFits(page, mac)
    expect(wide.overflow).toBeLessThanOrEqual(1)
    expect(wide.options.map((option) => option.onTop && option.inView)).toEqual([true, true])

    await resizeMainWindow(app, 700, 640)
    await page.waitForTimeout(800)
    await shot(page, 'mac-700')
    const narrow = await cardFits(page, mac)
    expect(narrow.overflow).toBeLessThanOrEqual(1)
    expect(narrow.options.map((option) => option.onTop && option.inView)).toEqual([true, true])

    const state = await page.evaluate(() => window.api.getPhoneState())
    expect(state.running).toBe(true)
    const phone = await openPhone(app, `http://127.0.0.1:${state.port}/?session=${SESSION}&view=chat`)
    const phoneCard = phone.getByTestId('chat-prompt-card')
    await expect(phoneCard).toBeVisible({ timeout: 20_000 })
    await shot(phone, 'phone-390')
    await expect(phoneCard.getByTestId('chat-prompt-question')).toContainText(ENDS)
    const onPhone = await cardFits(phone, '[data-testid="chat-view"]')
    expect(onPhone.overflow).toBeLessThanOrEqual(1)
    expect(onPhone.options.map((option) => option.onTop && option.inView)).toEqual([true, true])
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
