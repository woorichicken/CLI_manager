import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T319 — f5f1634e where it was reported: the Map's session pane (fb-1203 b943c54c), 1200×800 as the report. A Chat
 * session with every chip of the row (mode, Mine, Agents — another session wrote in —, model · effort, context) is
 * opened beside the Map; its row under the message box: no chip over another, none squeezed (its words over the
 * next), and when it does not fit it scrolls. The thread pane and the Board pane are the same ChatView in a panel.
 * T319_SHOTS=<folder> + T319_LABEL keep `<folder>/f5f1634e/<label>-map-pane.png` before the checks.
 */

const LABEL = process.env.T319_LABEL ?? 'after'
const HOME = 't319-home'
const LEAD = 't319-lead'
const AGENT = 't319-agent'
const CLAUDE_ID = '00000000-0000-4000-8000-00000000f319'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')

let ctx: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const chat = (page: Page) => page.locator('[data-testid="chat-view"][data-session-id]:not([data-thread-embedded]):visible').first()

test('T319 f5f1634e: the Map\'s session pane — the chat\'s row neither overlaps nor squeezes; it scrolls', async () => {
    test.setTimeout(180_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t319-'))
    dirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', slug(project), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t319', name: 'T319 map', path: project, sessions: [
            { id: HOME, name: 'T319 home' },
            { id: LEAD, name: 'T319 lead' },
            { id: AGENT, name: 'T319 agent', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` }
        ] }],
        {
            settings: { showSessionStatus: false, controlApi: { enabled: true, port: 0 } },
            config: { sessionRelations: [{ from: LEAD, to: AGENT, kind: 'opened', at: 1 }] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await waitForBufferText(page, AGENT, 'Claude Code (mock)', 20_000)

    // an answer from the session (model, effort, context) and a message the lead's session sent (Agents)
    await page.locator(`[data-session-item="${AGENT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    const composer = chat(page).getByTestId('chat-composer')
    await expect(composer).toBeVisible({ timeout: 15_000 })
    await composer.fill('first from me')
    await composer.press('Enter')
    await waitForBufferText(page, AGENT, 'ANSWER[1]: first from me', 10_000)
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'clim', 'control-api.json'), 'utf8')) as { url: string; token: string }
    const res = await fetch(`${discovery.url}/v1/sessions/${AGENT}/input`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't319', 'X-Caller-Session': LEAD },
        body: JSON.stringify({ text: '[Lead] status please' })
    })
    expect(res.status).toBe(200)
    await waitForBufferText(page, AGENT, 'Echo: [Lead] status please', 15_000)
    await page.locator(`[data-session-item="${HOME}"]`).first().click()

    // the Map, its pill → the session beside it
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await expect(page.locator('[data-map-page]')).toHaveAttribute('data-active', 'true')
    const pill = page.locator(`[data-map-page] [data-map-node="${AGENT}"]`)
    await expect(pill).toBeVisible({ timeout: 15_000 })
    await pill.click()
    const pane = page.locator(`[data-session-peek="${AGENT}"]`)
    await expect(pane.getByTestId('chat-view')).toBeVisible({ timeout: 15_000 })
    await expect(pane.getByTestId('chat-hide-agents')).toBeVisible({ timeout: 10_000 })
    await expect(pane.getByTestId('chat-model-chip')).toBeVisible({ timeout: 10_000 })
    const shots = process.env.T319_SHOTS
    if (shots) {
        fs.mkdirSync(path.join(shots, 'f5f1634e'), { recursive: true })
        await page.waitForTimeout(400)
        await page.screenshot({ path: path.join(shots, 'f5f1634e', `${LABEL}-map-pane.png`) })
    }

    const row = await pane.locator('.chat-composer-status').evaluate((el) => {
        const chips = Array.from(el.querySelectorAll<HTMLElement>('.chat-meta-chip, .chat-chip'))
            .map((c) => ({ name: c.getAttribute('data-testid') ?? c.className, box: c.getBoundingClientRect(), spill: c.scrollWidth - c.clientWidth }))
            .filter((c) => c.box.width > 0)
        const clash: string[] = []
        for (let i = 0; i < chips.length; i++) for (let j = i + 1; j < chips.length; j++) {
            const a = chips[i].box, b = chips[j].box
            const inside = (x: DOMRect, y: DOMRect) => x.left <= y.left + 1 && x.right >= y.right - 1
            if (!inside(a, b) && !inside(b, a) && a.left < b.right - 1 && b.left < a.right - 1) clash.push(`${chips[i].name} × ${chips[j].name}`)
        }
        return {
            clash,
            squeezed: chips.filter((c) => c.spill > 1).map((c) => `${c.name} +${c.spill}px`),
            spread: Math.max(...chips.map((c) => c.box.top)) - Math.min(...chips.map((c) => c.box.top)),
            scrolls: el.scrollWidth > el.clientWidth,
            overflowX: getComputedStyle(el).overflowX
        }
    })
    expect(row.clash, 'no chip over another').toEqual([])
    expect(row.squeezed, 'no chip squeezed, its words over the next').toEqual([])
    expect(row.overflowX).toBe('auto')
    // the row is a row: when it does not fit it scrolls, it does not wrap
    expect(row.spread).toBeLessThan(6)
})
