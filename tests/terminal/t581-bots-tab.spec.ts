import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, closeApp, launchAppWithWorkspaces, resizeMainWindow, expectFakeAgents, fakeAgentShell } from './helpers'

/**
 * T581 — the Bots tab (PR 3 of the bots plan, 2026-12-17; decision 0027). Two bots made over the Control API, each
 * behind its own executable named `claude` that runs chat-mock; `scribe` woken (a live session), `triage` asleep.
 * Checklist items: five of scribe's work (working · planned ×3 · waiting) and seven needs_you questions across both.
 *
 * View ▾ › Bots → opens the tab: Needs you lists five rows then «Show 2 more», oldest question first; a quick reply
 * is kept on the item (config.json) and reaches scribe's session as «[Item #n «…» answered] …»; the cards show the
 * session and its state, the open count and Up next (working, then planned); triage is Asleep until Wake… with one
 * line; a click on the session opens it beside the tab, Esc closes that first; Open session goes to it. While the tab
 * is behind, the bots folder is not listed (IPC count, the T311 way). 1280 and 900 do not overflow. The header button
 * opens it and goes away with its Header buttons switch.
 *
 * Fails on the code before this change: View ▾ has no `[data-view-tab="bots"]` and there is no `[data-bots-page]`.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SHOTS = process.env.T581_SHOTS ?? process.env.T58X_SHOTS ?? ''
const LABEL = process.env.T581_LABEL ?? 'after'

interface Discovery { url: string; token: string }

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery
    return async <T = any>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't581' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }
}

function readConfig(userDataDir: string): any {
    return JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
}

async function countInvokes(ctx: LaunchResult, channels: string[]): Promise<void> {
    await ctx.app.evaluate(({ ipcMain }, list) => {
        const g = globalThis as unknown as { __t581: Record<string, number> }
        g.__t581 = {}
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
        for (const channel of list) {
            const handler = handlers.get(channel)
            if (!handler) throw new Error(`no handler for ${channel}`)
            handlers.set(channel, (...a: unknown[]) => {
                g.__t581[channel] = (g.__t581[channel] ?? 0) + 1
                return handler(...a)
            })
        }
    }, channels)
}

async function takeCounts(ctx: LaunchResult): Promise<Record<string, number>> {
    return ctx.app.evaluate(() => {
        const g = globalThis as unknown as { __t581: Record<string, number> }
        const out = { ...g.__t581 }
        g.__t581 = {}
        return out
    })
}

test.describe('T581 Bots tab', () => {
    let ctx: LaunchResult | undefined
    const tempDirs: string[] = []
    const tempDir = (prefix: string) => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
        tempDirs.push(dir)
        return dir
    }

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('needs you, cards, quick answer, wake, peek, behind reads nothing, no overflow, header switch', async () => {
        test.setTimeout(300_000)
        const home = tempDir('climanger-t581-home-')
        const person = tempDir('climanger-t581-person-')
        const claudeDir = tempDir('climanger-t581-claude-')
        const bin = tempDir('climanger-t581-bin-')
        const fake = fakeAgentShell(tempDir('climanger-t581-fake-'))
        const agentFor = (bot: string): string => {
            const transcripts = path.join(claudeDir, 'projects', path.join(home, 'bots', bot).replace(/[^A-Za-z0-9]/g, '-'))
            fs.mkdirSync(transcripts, { recursive: true })
            const agent = path.join(bin, `claude-${bot}`, 'claude')
            fs.mkdirSync(path.dirname(agent), { recursive: true })
            fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(transcripts, 'seed.jsonl')} --work-ms 300 "$@"\n`, { mode: 0o755 })
            return agent
        }

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T581WS', path: person, sessions: [{ id: 't581-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, ...fake.env }
        })
        const c = ctx
        const { page } = c
        await resizeMainWindow(c.app, 1280, 800)
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        const outputOf = async (sessionId: string): Promise<string> =>
            ((await api<{ lines?: string[] }>('GET', `/v1/sessions/${sessionId}/output?mode=tail&lines=200`)).json.lines ?? []).join('\n')
        await expectFakeAgents(api, 't581-person', fake.bin)

        // two bots; scribe awake
        expect((await api('POST', '/v1/bots', { name: 'scribe', command: agentFor('scribe') })).status).toBe(201)
        expect((await api('POST', '/v1/bots', { name: 'triage', command: agentFor('triage') })).status).toBe(201)
        const woke = await api('POST', '/v1/bots/scribe/wake', { prompt: 'hello scribe' })
        expect(woke.status).toBe(200)
        const scribeSession = woke.json.sessionId as string
        await expect.poll(() => outputOf(scribeSession), { timeout: 60_000 }).toContain('ANSWER[1]')

        // scribe's work, then seven questions in the order they are asked
        const work = await api('POST', '/v1/checklists', {
            title: 'T581 work',
            items: ['Write notes', 'Plan release', 'Tidy docs', 'Later thing', 'Wait on CI'].map((text) => ({ text, assignee: 'bot:scribe' }))
        })
        const workId = work.json.checklist.id as string
        expect((await api('POST', `/v1/checklists/${workId}/items/1`, { status: 'working' })).status).toBe(200)
        expect((await api('POST', `/v1/checklists/${workId}/items/5`, { status: 'waiting', wait: 'CI' })).status).toBe(200)
        const askers = ['scribe', 'triage', 'scribe', 'triage', 'scribe', 'triage', 'scribe']
        const questions = await api('POST', '/v1/checklists', { title: 'T581 questions', items: askers.map((bot, i) => ({ text: `Q${i + 1} item`, assignee: `bot:${bot}` })) })
        const questionsId = questions.json.checklist.id as string
        for (let i = 0; i < askers.length; i++) {
            expect((await api('POST', `/v1/checklists/${questionsId}/items/${i + 1}`, { ask: { text: `Question ${i + 1}?\nmore words`, replies: ['Yes', 'No'] } })).status).toBe(200)
        }

        await countInvokes(c, ['list-bots'])
        await page.waitForTimeout(1500)
        expect((await takeCounts(c))['list-bots'] ?? 0, 'nothing lists the bots before the tab opens').toBe(0)

        // View ▾ › Bots →
        await page.getByTestId('sidebar-view-menu').click()
        const menu = page.getByTestId('sidebar-view-menu-list')
        await expect(menu.locator('[data-view-tab="bots"]')).toBeVisible()
        await expect(menu.locator('[data-view-tab="bots"] [data-preview-mark]')).toHaveCount(1)
        if (SHOTS) {
            fs.mkdirSync(SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(SHOTS, `t581-${LABEL}-view-menu-1280.png`) })
        }
        await menu.locator('[data-view-tab="bots"]').click()
        const bots = page.locator('[data-bots-page]')
        await expect(bots).toHaveAttribute('data-active', 'true')
        await expect(page.locator('[data-page-tab="app:bots"]')).toHaveCount(1)

        // Needs you: five, then «Show 2 more», oldest first
        const needs = bots.locator('[data-bots-need]')
        await expect(needs).toHaveCount(5, { timeout: 15_000 })
        await expect(bots.locator('[data-bots-needs-more]')).toHaveText('Show 2 more')
        expect(await needs.locator('[data-bots-need-question]').allInnerTexts()).toEqual(['Question 1?', 'Question 2?', 'Question 3?', 'Question 4?', 'Question 5?'])
        await bots.locator('[data-bots-needs-more]').click()
        await expect(needs).toHaveCount(7)

        // cards: scribe awake with Up next, triage asleep
        const scribe = bots.locator('[data-bot-card="scribe"]')
        const triage = bots.locator('[data-bot-card="triage"]')
        await expect(scribe.locator('[data-bot-card-session]')).toHaveAttribute('data-bot-card-session', scribeSession)
        await expect(scribe).not.toHaveAttribute('data-state', 'asleep')
        // open is the API's count (OPEN_ITEM_STATES — needs_you included): five of work and four questions
        await expect(scribe.locator('[data-bot-card-open]')).toHaveText('9 open')
        await expect(triage.locator('[data-bot-card-open]')).toHaveText('3 open')
        const listed = (await api<{ bots: Array<{ name: string; openItems: number }> }>('GET', '/v1/bots')).json.bots
        expect(Object.fromEntries(listed.map((b) => [b.name, b.openItems]))).toEqual({ scribe: 9, triage: 3 })
        await expect(scribe.locator('[data-bot-card-needs]')).toHaveText('4 needs you')
        expect(await scribe.locator('[data-bot-up-next]').evaluateAll((rows) => rows.map((row) => row.textContent))).toEqual(['Write notes#1', 'Plan release#2', 'Tidy docs#3'])
        await expect(triage).toHaveAttribute('data-state', 'asleep')
        await expect(triage.locator('[data-bot-card-asleep]')).toHaveText('Asleep')

        // after a few seconds in front the folder has been listed again
        await page.waitForTimeout(6000)
        expect((await takeCounts(c))['list-bots'] ?? 0).toBeGreaterThanOrEqual(2)

        for (const width of [1280, 900]) {
            await resizeMainWindow(c.app, width, 800)
            await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
            const fits = await page.evaluate(() => {
                const scroll = document.querySelector<HTMLElement>('[data-bots-scroll]')!
                const box = scroll.getBoundingClientRect()
                const inside = Array.from(document.querySelectorAll<HTMLElement>('[data-bot-card], [data-bots-need]')).every((el) => el.getBoundingClientRect().right <= box.right + 1)
                return { scroll: scroll.scrollWidth <= scroll.clientWidth + 1, inside }
            })
            expect(fits, `no overflow at ${width}`).toEqual({ scroll: true, inside: true })
            if (SHOTS) {
                await bots.locator('[data-bots-scroll]').evaluate((el) => { el.scrollTop = 0 })
                await page.screenshot({ path: path.join(SHOTS, `t581-${LABEL}-bots-${width}.png`) })
                await bots.locator('[data-bots-cards]').scrollIntoViewIfNeeded()
                await page.screenshot({ path: path.join(SHOTS, `t581-${LABEL}-cards-${width}.png`) })
            }
        }
        await resizeMainWindow(c.app, 1280, 800)

        // a quick reply to scribe's question 3: kept on the item, typed into scribe's session
        const q3 = bots.locator('[data-bots-need]').filter({ hasText: 'Question 3?' })
        await q3.locator('[data-bots-need-reply="Yes"]').click()
        await expect.poll(() => readConfig(c.userDataDir).checklists.find((l: any) => l.id === questionsId).items[2].answer?.text, { timeout: 10_000 }).toBe('Yes')
        await expect(bots.locator('[data-bots-need]')).toHaveCount(6)
        await expect.poll(() => outputOf(scribeSession), { timeout: 30_000 }).toContain('[Item #3 «Q3 item» answered] Yes')

        // Wake… on triage: one line, not empty; Esc with words in it closes the form, not the tab
        await triage.locator('[data-bot-wake]').click()
        await triage.locator('[data-bot-wake-input]').fill('never mind')
        await page.keyboard.press('Escape')
        await expect(triage.locator('[data-bot-wake-form]')).toHaveCount(0)
        await expect(bots).toHaveAttribute('data-active', 'true')
        await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute('data-bot-wake'))).toBe(true)
        // the same from the Wake button, reached with Tab: Esc still closes the form only (B-2 — it used to send the tab back)
        await triage.locator('[data-bot-wake]').click()
        await triage.locator('[data-bot-wake-input]').fill('never mind')
        await page.keyboard.press('Tab')
        await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute('data-bot-wake-send'))).toBe(true)
        await page.keyboard.press('Escape')
        await expect(triage.locator('[data-bot-wake-form]')).toHaveCount(0)
        await expect(bots).toHaveAttribute('data-active', 'true')
        await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute('data-bot-wake'))).toBe(true)
        await triage.locator('[data-bot-wake]').click()
        await expect(triage.locator('[data-bot-wake-send]')).toBeDisabled()
        await triage.locator('[data-bot-wake-input]').fill('look at the queue')
        await triage.locator('[data-bot-wake-send]').click()
        await expect(triage).not.toHaveAttribute('data-state', 'asleep', { timeout: 60_000 })
        const triageSession = (await triage.locator('[data-bot-card-session]').getAttribute('data-bot-card-session'))!
        expect(triageSession).not.toBe('')
        expect(readConfig(c.userDataDir).workspaces.flatMap((w: any) => w.sessions).find((s: any) => s.id === triageSession)).toMatchObject({ bot: 'triage' })

        // an answer in the person's own words to triage's question 2
        const q2 = bots.locator('[data-bots-need]').filter({ hasText: 'Question 2?' })
        await q2.locator('[data-bots-need-input]').fill('the red one')
        await q2.locator('[data-bots-need-input]').press('Enter')
        await expect.poll(() => readConfig(c.userDataDir).checklists.find((l: any) => l.id === questionsId).items[1].answer?.text, { timeout: 10_000 }).toBe('the red one')
        await expect.poll(() => outputOf(triageSession), { timeout: 60_000 }).toContain('[Item #2 «Q2 item» answered] the red one')

        // a click on scribe's session: beside the tab; Esc closes the panel first and the keys go back to the name
        const opener = async (id: string): Promise<boolean> =>
            page.evaluate((sid) => document.activeElement?.closest(`[data-bot-card-session="${sid}"]`) !== null && document.activeElement?.hasAttribute('data-bot-card-session-name') === true, id)
        await scribe.locator('[data-bot-card-session-name]').click()
        await expect(page.locator(`[data-session-peek="${scribeSession}"]`)).toBeVisible({ timeout: 10_000 })
        await expect(bots).toHaveAttribute('data-active', 'true')
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `t581-${LABEL}-peek-1280.png`) })
        await page.keyboard.press('Escape')
        await expect(page.locator(`[data-session-peek="${scribeSession}"]`)).toHaveCount(0)
        await expect(bots).toHaveAttribute('data-active', 'true')
        await expect.poll(() => opener(scribeSession)).toBe(true)
        // ✕ in the panel: the same
        await scribe.locator('[data-bot-card-session-name]').click()
        await page.locator(`[data-session-peek="${scribeSession}"] [data-testid="chat-thread-panel-close"]`).click()
        await expect(page.locator(`[data-session-peek="${scribeSession}"]`)).toHaveCount(0)
        await expect.poll(() => opener(scribeSession)).toBe(true)
        // the session behind the panel ends: the panel goes and the keys stay on the page, not the body
        await triage.locator('[data-bot-card-session-name]').click()
        await expect(page.locator(`[data-session-peek="${triageSession}"]`)).toBeVisible({ timeout: 10_000 })
        expect((await api('DELETE', `/v1/sessions/${triageSession}`)).status).toBe(200)
        await expect(page.locator(`[data-session-peek="${triageSession}"]`)).toHaveCount(0, { timeout: 10_000 })
        await expect(triage).toHaveAttribute('data-state', 'asleep')
        await expect.poll(() => page.evaluate(() => document.activeElement !== document.body && document.activeElement?.closest('[data-bots-page]') !== null)).toBe(true)
        await page.keyboard.press('Escape')
        await expect(bots).not.toHaveAttribute('data-active', 'true')
        await page.locator('[data-page-tab="app:bots"]').click()
        await expect(bots).toHaveAttribute('data-active', 'true')

        // Open session: the session in front, the tab behind — and behind it lists nothing
        await scribe.locator('[data-bot-open-session]').click()
        await expect(bots).not.toHaveAttribute('data-active', 'true')
        await expect(page.locator(`[data-session-id="${scribeSession}"] .xterm`)).toBeVisible({ timeout: 10_000 })
        await takeCounts(c)
        await page.waitForTimeout(6500)
        expect((await takeCounts(c))['list-bots'] ?? 0, 'behind the sessions the tab lists nothing').toBe(0)

        // the header button: opens it, again sends it back; its switch hides it
        const button = page.locator('[data-bots-button]')
        await expect(button).toBeVisible()
        await expect(button).toHaveAttribute('title', 'Bots')
        await button.click()
        await expect(bots).toHaveAttribute('data-active', 'true')
        await page.keyboard.press('Escape')
        await expect(bots).not.toHaveAttribute('data-active', 'true')
        await button.click()
        await expect(bots).toHaveAttribute('data-active', 'true')
        await button.click()
        await expect(bots).not.toHaveAttribute('data-active', 'true')
        await page.locator('button[title^="Settings"]').first().click()
        await page.getByTestId('settings-category-sidebar').click()
        const card = page.getByTestId('settings-header-buttons')
        await card.scrollIntoViewIfNeeded()
        await expect(card.locator('[data-header-button="bots"]')).toHaveAttribute('aria-checked', 'true')
        await card.locator('[data-header-button="bots"]').click()
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await expect(button).toHaveCount(0, { timeout: 15_000 })
        await expect.poll(() => readConfig(c.userDataDir).settings.hiddenHeaderButtons).toEqual(['bots'])
        expect(c.pageErrors).toEqual([])
    })

    test('no bots: the empty state and New bot…; 390 wide without overflow; the status poller follows the tab as the Board\'s', async () => {
        test.setTimeout(120_000)
        const home = tempDir('climanger-t581e-home-')
        const person = tempDir('climanger-t581e-person-')
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T581E', path: person, sessions: [{ id: 't581e', name: 'Shell' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home }
        })
        const { page, app } = ctx
        const c = ctx
        await resizeMainWindow(app, 1280, 800)
        const ticks = () => c.app.evaluate(() => ((globalThis as { __sessionScreenStatusTicks?: unknown[] }).__sessionScreenStatusTicks ?? []).length)
        const before = await ticks()
        await page.waitForTimeout(2200)
        expect(await ticks(), 'no poller before the tab (the sidebar setting is off)').toBe(before)
        await page.locator('[data-bots-button]').click()
        const bots = page.locator('[data-bots-page]')
        await expect(bots.locator('[data-bots-empty]')).toBeVisible({ timeout: 10_000 })
        await expect(bots.locator('[data-bots-needs-you]')).toHaveCount(0)
        // Esc with a name typed closes the form (not the tab) and the keys go back to New bot…
        await bots.locator('[data-bots-new]').click()
        await bots.locator('[data-bots-new-name]').fill('draft')
        await page.keyboard.press('Escape')
        await expect(bots.locator('[data-bots-new-form]')).toHaveCount(0)
        await expect(bots).toHaveAttribute('data-active', 'true')
        await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute('data-bots-new'))).toBe(true)
        await page.keyboard.press('Escape')
        await expect(bots).not.toHaveAttribute('data-active', 'true')
        await page.locator('[data-bots-button]').click()
        await expect(bots).toHaveAttribute('data-active', 'true')
        await bots.locator('[data-bots-new]').click()
        const name = bots.locator('[data-bots-new-name]')
        await name.fill('Bad Name')
        await expect(bots.locator('[data-bots-new-create]')).toBeDisabled()
        await name.fill('helper')
        await expect(bots.locator('[data-bots-new-hint]')).toContainText(path.join(home, 'bots', 'helper'))
        await bots.locator('[data-bots-new-create]').click()
        await expect(bots.locator('[data-bot-card="helper"]')).toBeVisible({ timeout: 10_000 })
        await expect(bots.locator('[data-bots-empty]')).toHaveCount(0)
        expect(fs.existsSync(path.join(home, 'bots', 'helper', 'SOUL.md'))).toBe(true)

        // a question for helper, then 390 wide with the sidebar closed: nothing runs off the right
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        const made = await api('POST', '/v1/checklists', { title: 'T581 narrow', items: [{ text: 'A long item title that has to fit a narrow window', assignee: 'bot:helper' }] })
        expect((await api('POST', `/v1/checklists/${made.json.checklist.id}/items/1`, { ask: { text: 'Which of the two?', replies: ['The first', 'The second'] } })).status).toBe(200)
        await expect(bots.locator('[data-bots-need]')).toHaveCount(1, { timeout: 10_000 })
        await resizeMainWindow(app, 390, 800)
        await page.locator('button[title^="Close Sidebar"]').first().click()
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(390)
        const narrow = await page.evaluate(() => {
            const scroll = document.querySelector<HTMLElement>('[data-bots-scroll]')!
            const box = scroll.getBoundingClientRect()
            const parts = Array.from(document.querySelectorAll<HTMLElement>('[data-bot-card], [data-bots-need], [data-bots-cards]'))
            return { scroll: scroll.scrollWidth <= scroll.clientWidth + 1, inside: parts.every((el) => el.getBoundingClientRect().right <= box.right + 1), page: document.documentElement.scrollWidth <= innerWidth }
        })
        expect(narrow).toEqual({ scroll: true, inside: true, page: true })
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `t581-${LABEL}-bots-390.png`) })
        // the sidebar open in a 560 window: the card column is narrower than a card's 260 px minimum (B-2 — the 390 case
        // above leaves about 358 px, which the old minmax(260px, 1fr) fitted too), and still nothing runs off
        await resizeMainWindow(app, 560, 800)
        await page.locator('button[title^="Open Sidebar"]').first().click()
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(560)
        const squeezed = await page.evaluate(() => {
            const scroll = document.querySelector<HTMLElement>('[data-bots-scroll]')!
            const box = scroll.getBoundingClientRect()
            const cards = document.querySelector<HTMLElement>('[data-bots-cards]')!
            const parts = Array.from(document.querySelectorAll<HTMLElement>('[data-bot-card], [data-bots-cards]'))
            return { narrower: cards.getBoundingClientRect().width < 260, scroll: scroll.scrollWidth <= scroll.clientWidth + 1, inside: parts.every((el) => el.getBoundingClientRect().right <= box.right + 1) }
        })
        expect(squeezed).toEqual({ narrower: true, scroll: true, inside: true })

        // the poller runs while the tab is open — in front and behind, the Board's and the Map's rule (decision 0017:
        // a turn that ends while it is off is never seen ending) — and stops when the tab closes
        const open = await ticks()
        await page.waitForTimeout(2200)
        expect(await ticks(), 'runs in front').toBeGreaterThan(open)
        await bots.locator('[data-bots-count]').click()
        await page.keyboard.press('Escape')
        await expect(bots).not.toHaveAttribute('data-active', 'true')
        // past the nudge the move itself makes (one tick at once — B-2): the count is taken after 1.2 s, then 2+ ticks
        await page.waitForTimeout(1200)
        const behind = await ticks()
        await page.waitForTimeout(2200)
        expect(await ticks(), 'runs behind, as the Board and the Map').toBeGreaterThanOrEqual(behind + 2)
        await resizeMainWindow(app, 1280, 800)
        await page.locator('[data-page-tab-close="app:bots"]').click()
        await expect(page.locator('[data-page-tab="app:bots"]')).toHaveCount(0)
        await page.waitForTimeout(1200)
        const closed = await ticks()
        await page.waitForTimeout(2200)
        expect(await ticks(), 'stops with the tab').toBe(closed)
        expect(ctx.pageErrors).toEqual([])
    })
})
