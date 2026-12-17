import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, waitForBufferText, type LaunchResult } from './helpers'

/**
 * T511 What's new Tip over a new session's Chat (fb-1217 6af2f79f): the Tip that shows 1.5 s after a session
 * is on screen covers no control — not the Chat's Send, model chip or input box, nor anything else the person
 * can press — in one session and side by side; and it does not stay on top of a page tab (Board) opened after it.
 * T511_SHOTS + T511_LABEL save a capture before the checks.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const LABEL = process.env.T511_LABEL ?? 'run'

let ctx: LaunchResult | null = null
let root: string | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T511_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

function session(id: string, name: string, transcript: string, conversation: string) {
    return { id, name, cliSessionId: conversation, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` }
}

async function launch(): Promise<LaunchResult> {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't511-'))
    const project = path.join(root, 'project')
    const claudeDir = path.join(root, 'claude')
    fs.mkdirSync(project, { recursive: true })
    const one = '00000000-0000-4000-8000-0000000c5111'
    const two = '00000000-0000-4000-8000-0000000c5112'
    const transcripts = [one, two].map((id) => path.join(claudeDir, 'projects', 'x', `${id}.jsonl`))
    fs.mkdirSync(path.dirname(transcripts[0]), { recursive: true })
    for (const file of transcripts) fs.writeFileSync(file, '')
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t511', name: 'T511', path: project, sessions: [session('t511-a', 'T511 A', transcripts[0], one), session('t511-b', 'T511 B', transcripts[1], two)] }],
        { env: { CLAUDE_CONFIG_DIR: claudeDir }, config: { onboarding: { finishedAt: 1, mainAgent: 'claude', whatsNewSeen: [] } } }
    )
    await resizeMainWindow(ctx.app, 1200, 800)
    await waitForBufferText(ctx.page, 't511-a', 'Claude Code (mock)', 20_000)
    return ctx
}

/** Every visible control whose centre the Tip takes: the element at that point is inside the Tip. */
function controlsUnderTip(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const tip = document.querySelector('[data-whats-new-tip]')
        if (!tip) return ['no tip']
        const covered: string[] = []
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, textarea, input, [role="button"], a[href]'))) {
            if (tip.contains(el)) continue
            const box = el.getBoundingClientRect()
            if (box.width === 0 || box.height === 0 || getComputedStyle(el).visibility === 'hidden') continue
            const x = box.left + box.width / 2
            const y = box.top + box.height / 2
            if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue
            const top = document.elementFromPoint(x, y)
            if (top && tip.contains(top)) covered.push(el.getAttribute('data-testid') ?? el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.textContent?.trim().slice(0, 30) ?? el.tagName)
        }
        const r = tip.getBoundingClientRect()
        if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) covered.push('tip outside the window')
        return covered
    })
}

test('T511 the What\'s new Tip covers no control of a new session\'s Chat, side by side too, and hides under a page tab', async () => {
    test.setTimeout(150_000)
    const { page } = await launch()
    await page.getByText('T511 A', { exact: true }).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const chat = page.locator('[data-testid="chat-view"][data-session-id="t511-a"]')
    await expect(chat.getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    const tip = page.locator('[data-whats-new-tip]')
    await expect(tip).toBeVisible({ timeout: 10_000 })
    await shot(page, 't511-tip-single')
    expect.soft(await controlsUnderTip(page)).toEqual([])
    const send = chat.locator('button[aria-label^="Send"], [data-testid="chat-send"]').first()
    const sendBox = await send.boundingBox()
    if (sendBox) {
        const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-whats-new-tip]'), [sendBox.x + sendBox.width / 2, sendBox.y + sendBox.height / 2])
        expect.soft(hit).toBe(false)
    }

    await page.locator('[data-session-tab="t511-a"]').click({ button: 'right' })
    const keep = page.getByText('Keep Open', { exact: true })
    if (await keep.count()) await keep.click()
    else await page.keyboard.press('Escape')
    await page.locator('[data-session-item="t511-b"]').first().click()
    await page.locator('[data-session-tab="t511-a"]').click({ button: 'right' })
    await page.getByText('Open Side by Side', { exact: true }).click()
    await expect(page.getByRole('button', { name: 'Remove from split' })).toHaveCount(2, { timeout: 10_000 })
    await page.waitForTimeout(500)
    await shot(page, 't511-tip-split')
    expect.soft(await controlsUnderTip(page)).toEqual([])

    await page.keyboard.press('Meta+4')
    await expect(page.locator('[data-page-tab="app:board"][data-active="true"], [data-board-page]').first()).toBeVisible({ timeout: 10_000 })
    await expect.soft(tip).toBeHidden()
    await page.locator('[data-session-tab="t511-a"]').click()
    await shot(page, 't511-tip-back')
    await expect.soft(tip).toBeVisible({ timeout: 5_000 })
    expect(ctx!.pageErrors).toEqual([])
})
