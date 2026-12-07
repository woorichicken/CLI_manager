import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T396 — fb-1206 d8a0006b · 770ed2c3 「여기에도 해당 세션에 대한 메모가 필요하지 않을까」: the Board's and the Map's
 * session panel holds that session's memo, as a thread card holds the thread's (T296).
 *
 *  - Map pill → panel: the session's memo button is in the panel's title row (clear of the name, ✕ and «Go to
 *    session»); it opens the session's one pad inside the panel, and what is typed there is that session's
 *    config.json `memo`. A few seconds of page refresh do not take the keyboard or the caret out of the pad.
 *  - Escape in the pad closes the pad, not the panel; ⌘J with the keyboard in the panel opens and closes that memo.
 *  - At the panel's narrowest the title row does not overflow and the pad stays inside the panel.
 *  - Closing the panel puts the memo back where it was: the session's own area. Moving the panel to another session
 *    with the pad open and a save pending keeps the save; the panel then holds only the new session's memo.
 *  - Board card → panel, for the session that is itself under the page: the memo is drawn in the panel too, and goes
 *    back to the session area (8px from its top) when the panel closes — typing when it closes, the save lands and
 *    the keyboard stays on the Board. An open pad coming into a panel takes no keyboard from it (an empty memo stays
 *    its text box, the case that took it).
 *
 * Checks are soft so a run on the build before this change goes to the end and leaves its captures:
 * `T396_SHOTS=<dir>` (+ `T396_LABEL`) saves `r3-<label>-{map-peek,map-memo-open,board-peek}.png` at 1280×800.
 * Fails on the code before this change: the panel has no memo button.
 */

const SHOTS = process.env.T396_SHOTS
const LABEL = process.env.T396_LABEL ?? 'after'

const HOME = 't396-home'
const AGENT = 't396-agent'
const LEAD = 't396-lead'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f396'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

type Box = { x: number; y: number; width: number; height: number }
const intersects = (a: Box, b: Box): boolean => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
const inside = (a: Box, b: Box): boolean => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.width <= b.x + b.width + 0.5 && a.y + a.height <= b.y + b.height + 0.5

const peek = (page: Page, id?: string): Locator => page.locator(id ? `[data-session-peek="${id}"]` : '[data-session-peek]')
const toggle = (page: Page, id: string): Locator => page.locator(`[data-session-memo-toggle="${id}"]`)
const pad = (page: Page, id: string): Locator => page.locator(`[data-session-memo-panel="${id}"]`)

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `r3-${LABEL}-${name}.png`) })
}

function storedMemo(userDataDir: string, sessionId: string): string {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
    for (const workspace of config.workspaces) {
        const found = workspace.sessions.find((session: { id: string }) => session.id === sessionId)
        if (found) return found.memo ?? ''
    }
    return ''
}

const focusIn = (page: Page, selector: string): Promise<boolean> =>
    page.evaluate((sel) => Boolean(document.activeElement?.closest(sel)), selector)

async function openView(page: Page, view: 'map' | 'board'): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator(`[data-view-tab="${view}"]`).click()
}

/** The memo button sits in the panel's title row, clear of the name, ✕ and «Go to session». */
async function checkButtonPlace(panel: Locator, id: string, label: string): Promise<void> {
    const button = panel.locator(`[data-session-memo-toggle="${id}"]`)
    await expect.soft(button, `${label}: the memo button is in the panel`).toBeVisible({ timeout: 5000 })
    if (!(await button.count())) return
    await expect.soft(button).toHaveAttribute('data-memo-place', 'peek')
    const mine = (await button.boundingBox())!
    const header = (await panel.locator('.chat-thread-panel-header').boundingBox())!
    const title = (await panel.locator('.chat-thread-panel-title').boundingBox())!
    expect.soft(inside(mine, header), `${label}: button ${JSON.stringify(mine)} in the header ${JSON.stringify(header)}`).toBe(true)
    expect.soft(mine.y < title.y + title.height && mine.y + mine.height > title.y, `${label}: on the title row ${JSON.stringify(title)}`).toBe(true)
    for (const [what, locator] of [
        ['close', panel.getByTestId('chat-thread-panel-close')],
        ['go to session', panel.getByTestId('chat-thread-open-session')],
        ['name', panel.locator('.chat-thread-panel-name').first()]
    ] as const) {
        const other = await locator.boundingBox()
        if (other) expect.soft(intersects(mine, other), `${label}: not over the ${what} ${JSON.stringify(other)}`).toBe(false)
    }
    const overflow = await panel.locator('.chat-thread-panel-header').evaluate((el) => {
        const rows = [el, ...Array.from(el.children)] as HTMLElement[]
        return rows.filter((row) => row.scrollWidth > row.clientWidth + 1).map((row) => row.className)
    })
    expect.soft(overflow, `${label}: nothing in the header overflows`).toEqual([])
}

test('T396 d8a0006b · 770ed2c3: the Map and Board session panel holds that session memo', async () => {
    test.setTimeout(240_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t396-'))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', claudeProjectSlug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t396', name: 'T396 project', path: project, sessions: [
            { id: HOME, name: 'T396 home' },
            { id: LEAD, name: 'T396 lead' },
            { id: AGENT, name: 'T396 agent with a long name to fill the title row', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }
        ] }],
        {
            settings: { showSessionStatus: false },
            config: { sessionRelations: [{ from: LEAD, to: AGENT, kind: 'opened', at: 1 }] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    const { app, page, userDataDir } = ctx
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1280)
    await waitForBufferText(page, AGENT, 'Claude Code (mock)', 20_000)
    await page.locator(`[data-session-item="${HOME}"]`).first().click()
    const homeArea = (await page.locator(`[data-session-id="${HOME}"]`).first().boundingBox())!

    // ── the Map: a pill's panel
    await openView(page, 'map')
    const pill = page.locator(`[data-map-page] [data-map-node="${AGENT}"]`)
    await expect(pill).toBeVisible({ timeout: 15_000 })
    await pill.click()
    const panel = peek(page, AGENT)
    await expect(panel).toBeVisible()
    await expect(panel.getByTestId('chat-composer')).toBeVisible({ timeout: 15_000 })
    await shot(page, 'map-peek')
    await checkButtonPlace(panel, AGENT, 'Map 1280')

    const agentPad = pad(page, AGENT)
    const agentToggle = panel.locator(`[data-session-memo-toggle="${AGENT}"]`)
    if (await agentToggle.count()) {
        await agentToggle.click()
        await expect.soft(agentPad).toBeVisible()
        expect.soft(await agentPad.evaluate((el) => Boolean(el.closest('[data-session-peek]')))).toBe(true)
        await agentPad.locator('textarea').fill('T396 map note')
        await expect.poll(() => storedMemo(userDataDir, AGENT), { timeout: 5000 }).toBe('T396 map note')
        expect.soft(storedMemo(userDataDir, HOME)).toBe('')
        const padBox = (await agentPad.boundingBox())!
        expect.soft(inside(padBox, (await panel.boundingBox())!), `pad ${JSON.stringify(padBox)} in the panel`).toBe(true)
    }
    await shot(page, 'map-memo-open')

    if (await agentPad.count()) {
        // the page refreshes its peeks every few seconds: the pad keeps the keyboard and the caret
        const box = agentPad.locator('textarea')
        await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(4, 4))
        await page.waitForTimeout(3500)
        await expect.soft(box).toBeFocused()
        await page.keyboard.type('X')
        await expect.soft(box).toHaveValue('T396X map note')
        await expect.poll(() => storedMemo(userDataDir, AGENT), { timeout: 5000 }).toBe('T396X map note')
        // Escape closes the pad, not the panel; the keyboard stays in the panel
        await box.press('Escape')
        await expect.soft(agentPad).toHaveCount(0)
        await expect.soft(panel).toBeVisible()
        await expect.poll(() => focusIn(page, '[data-session-peek]')).toBe(true)
    }

    // ⌘J with the keyboard in the panel: that session's memo, not the one under the page
    await panel.getByTestId('chat-composer').click()
    await page.keyboard.press('Meta+J')
    await expect.soft(agentPad).toBeVisible()
    await expect.soft(pad(page, HOME)).toHaveCount(0)
    if (await agentPad.count()) await expect.soft(agentPad.locator('textarea')).toHaveValue('T396X map note')
    await page.keyboard.press('Meta+J')
    await expect.soft(agentPad).toHaveCount(0)

    // the panel at its narrowest: the title row still fits, the pad stays inside
    const handle = panel.getByTestId('chat-thread-panel-resize')
    await handle.focus()
    await page.keyboard.press('End')
    await expect.poll(async () => Math.round((await panel.boundingBox())!.width), { timeout: 3000 }).toBeLessThanOrEqual(302)
    await checkButtonPlace(panel, AGENT, 'Map narrowest')
    if (await agentToggle.count()) {
        await agentToggle.click()
        await expect.soft(agentPad).toBeVisible()
        if (await agentPad.count()) {
            const padBox = (await agentPad.boundingBox())!
            expect.soft(inside(padBox, (await panel.boundingBox())!), `narrow pad ${JSON.stringify(padBox)}`).toBe(true)
            // the open pad covers the panel's ✕, as a thread card's does (T296): closed first
            await agentPad.locator('textarea').press('Escape')
        }
    }
    await handle.dblclick()

    // closing the panel: the memo goes back to the session's own area (hidden here — it is not on screen)
    await panel.getByTestId('chat-thread-panel-close').click()
    await expect(peek(page)).toHaveCount(0)
    await expect.soft(page.locator(`[data-session-peek] [data-session-memo-toggle]`)).toHaveCount(0)
    await expect.soft(toggle(page, AGENT)).toHaveCount(0)

    // the panel moved to another session with the pad open and a save pending: the save lands, and the panel holds
    // only the new session's memo
    await pill.click()
    await expect(panel).toBeVisible()
    if (await agentToggle.count()) {
        await agentToggle.click()
        const box = agentPad.locator('textarea')
        await expect.soft(box).toBeFocused()
        await box.press('End')
        await page.keyboard.type('Y')
        await page.locator(`[data-map-page] [data-map-node="${LEAD}"]`).click()
        await expect(peek(page, LEAD)).toBeVisible()
        await expect.poll(() => storedMemo(userDataDir, AGENT), { timeout: 5000 }).toBe('T396X map noteY')
        await expect.soft(peek(page, LEAD).locator(`[data-session-memo-toggle="${LEAD}"]`)).toBeVisible()
        await expect.soft(page.locator(`[data-session-peek] [data-session-memo-toggle="${AGENT}"]`)).toHaveCount(0)
        await peek(page, LEAD).getByTestId('chat-thread-panel-close').click()
        await expect(peek(page)).toHaveCount(0)
    }

    // ── the Board: the session under the page, in its panel
    await openView(page, 'board')
    const card = page.locator(`[data-board-card="${HOME}"]`)
    await expect(card).toBeVisible({ timeout: 15_000 })
    await card.click()
    const homePanel = peek(page, HOME)
    await expect(homePanel).toBeVisible()
    await page.waitForTimeout(300)
    await shot(page, 'board-peek')
    await checkButtonPlace(homePanel, HOME, 'Board 1280')
    const homeToggle = homePanel.locator(`[data-session-memo-toggle="${HOME}"]`)
    if (await homeToggle.count()) {
        await homeToggle.click()
        await expect.soft(pad(page, HOME)).toBeVisible()
        expect.soft(await pad(page, HOME).evaluate((el) => Boolean(el.closest('[data-session-peek]')))).toBe(true)
        await pad(page, HOME).locator('textarea').fill('T396 board note')
        await expect.poll(() => storedMemo(userDataDir, HOME), { timeout: 5000 }).toBe('T396 board note')
        await pad(page, HOME).locator('textarea').press('Escape')
        await expect.soft(pad(page, HOME)).toHaveCount(0)
        // typing when the panel closes (its ✕ is under the open pad, as a thread card's): the save lands, the memo
        // goes back to the session area under the page, and the keyboard stays on the Board — not under it
        await homeToggle.click()
        await page.keyboard.press('End')
        await page.keyboard.type('Z')
        await homePanel.getByTestId('chat-thread-panel-close').evaluate((el: HTMLElement) => el.click())
        await expect(peek(page)).toHaveCount(0)
        await expect.poll(() => storedMemo(userDataDir, HOME), { timeout: 5000 }).toBe('T396 board noteZ')
        await expect.poll(() => focusIn(page, '[data-board-page]')).toBe(true)
        await expect.soft(toggle(page, HOME)).toHaveAttribute('data-memo-place', 'session')
        expect.soft(await toggle(page, HOME).evaluate((el) => el.parentElement?.getAttribute('data-session-id'))).toBe(HOME)
        // its pad still open, the session's panel again: the pad comes into the panel without taking the keyboard
        await card.click()
        await expect(homePanel).toBeVisible()
        await expect.soft(homePanel.locator(`[data-session-memo-panel="${HOME}"]`)).toBeVisible()
        await page.waitForTimeout(300)
        expect.soft(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('TEXTAREA')
        await expect.poll(() => focusIn(page, '[data-session-peek]')).toBe(true)
        await page.keyboard.press('Escape')
        await expect(peek(page)).toHaveCount(0)
    } else {
        await homePanel.getByTestId('chat-thread-panel-close').click()
        await expect(peek(page)).toHaveCount(0)
    }
    // back in the session area under the page
    await expect.soft(toggle(page, HOME)).toHaveAttribute('data-memo-place', 'session')

    // to the session: the memo at its top, with what was typed in the panel
    await page.locator(`[data-session-item="${HOME}"]`).first().click()
    await expect(page.locator('[data-board-page][data-active="true"]')).toHaveCount(0)
    await expect.poll(async () => Math.round((await toggle(page, HOME).boundingBox())!.y - homeArea.y), { timeout: 5000 }).toBe(8)
    // still open from the Board (shown as text while not edited)
    if (!(await pad(page, HOME).isVisible())) await toggle(page, HOME).click()
    await expect.soft(pad(page, HOME)).toContainText('T396 board noteZ')
    await pad(page, HOME).getByRole('button', { name: 'Close memo' }).click()
    await expect.soft(pad(page, HOME)).toHaveCount(0)

    await page.locator(`[data-session-item="${AGENT}"]`).first().click()
    await expect(toggle(page, AGENT)).toHaveAttribute('data-memo-place', 'session', { timeout: 10_000 })
    if (!(await pad(page, AGENT).isVisible())) await toggle(page, AGENT).click()
    await expect.soft(pad(page, AGENT)).toContainText('T396X map noteY')

    // an empty memo stays its text box when open: opened on the session, then the session's panel on the Map — the
    // pad comes along without taking the keyboard from the panel
    await page.locator(`[data-session-item="${LEAD}"]`).first().click()
    await expect(toggle(page, LEAD)).toHaveAttribute('data-memo-place', 'session', { timeout: 10_000 })
    await toggle(page, LEAD).click()
    await expect(pad(page, LEAD).locator('textarea')).toBeFocused()
    await page.locator('[data-page-tab="app:map"]').click()
    await page.locator(`[data-map-page] [data-map-node="${LEAD}"]`).click()
    await expect(peek(page, LEAD)).toBeVisible()
    await expect.soft(peek(page, LEAD).locator(`[data-session-memo-panel="${LEAD}"] textarea`)).toBeVisible()
    await page.waitForTimeout(400)
    expect.soft(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('TEXTAREA')
    expect.soft(await focusIn(page, '[data-session-peek]')).toBe(true)
})
