import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, activateSession, resizeMainWindow, LaunchResult, REPO_ROOT, openMapAround } from './helpers'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T35 — Related sessions (the Map tab's Around · List — decision 0017; the header button is gone).
 *
 * An agent in session LEAD opens a worker and types into a talk session
 * through the Control API, saying who it is with X-Caller-Session. Typing
 * relates nothing (decision 0020); LEAD takes the talk session with the
 * relation API. Both show up in LEAD's Related sessions dialog — with state, last line, memo
 * and the talk badge — and the user adds sessions by hand, goes to one, opens
 * three beside LEAD (LEAD in the first pane, a fourth pick refused) and
 * removes one. An agent closing a session and the user
 * deleting one each take it off the list at once. The list survives a restart.
 *
 * Judged at the ends: the Map tab's list in the DOM, the split view slots, and
 * config.json on disk (the pair counts the header button used to show).
 */

const LEAD = 'rs-lead-0000-4000-8000-000000000001'
const TALK = 'rs-talk-0000-4000-8000-000000000002'
const SHELL = 'rs-shell-000-4000-8000-000000000003'
const SITE = 'rs-site-0000-4000-8000-000000000004'
const LEAD_NAME = 'AI: rs1021 related sessions'
const TALK_MEMO = 'Ask about the API shape before closing'
const AGENT = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box`

interface Discovery {
    url: string
    token: string
}

test.describe('T35 related sessions', () => {
    let ctx: LaunchResult | undefined
    let relaunched: ElectronApplication | null = null
    const temps: string[] = []
    const tempDir = (prefix: string): string => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(dir)
        return dir
    }

    test.afterEach(async () => {
        if (relaunched) await relaunched.close().catch(() => undefined)
        relaunched = null
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('recorded by the API, added and removed by hand, kept across a restart, gone when closed', async () => {
        // Screenshots for the review page go wherever the run asks; the test output folder otherwise.
        const shots = process.env.RELATED_SESSIONS_SHOTS ?? test.info().outputPath()
        fs.mkdirSync(shots, { recursive: true })
        const climanagerHome = tempDir('climanger-t35-home-')
        const folder = tempDir('climanger-t35-ws-')
        const env = { CLIMANAGER_HOME: climanagerHome }

        ctx = await launchAppWithWorkspaces(
            [
                {
                    id: 'ws-rs', name: 'CLImanger', path: folder, sessions: [
                        { id: LEAD, name: LEAD_NAME },
                        { id: TALK, name: '링크 다음 갈래', role: 'talk', memo: TALK_MEMO },
                        { id: SHELL, name: 'zsh' }
                    ]
                },
                { id: 'ws-site', name: 'solhun-web-page', path: folder, sessions: [{ id: SITE, name: 'dev server' }] }
            ],
            { settings: { controlApi: { enabled: true, port: 0 } }, env }
        )
        const { page } = ctx
        await resizeMainWindow(ctx.app, 1400, 860)

        const discoveryPath = path.join(climanagerHome, 'control-api.json')
        await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
        const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf-8')) as Discovery
        const api = async <T = unknown>(method: string, route: string, body?: unknown, caller?: string): Promise<{ status: number; json: T }> => {
            const res = await fetch(discovery.url + route, {
                method,
                headers: {
                    Authorization: `Bearer ${discovery.token}`,
                    'Content-Type': 'application/json',
                    'X-Client-Name': 't35',
                    ...(caller !== undefined ? { 'X-Caller-Session': caller } : {})
                },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            const text = await res.text()
            return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
        }
        const relationsOnDisk = (userDataDir: string): SessionRelation[] =>
            JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).sessionRelations ?? []

        // How many sessions are related to `id` — what the header's Related button counted before it left the header
        // (decision 0017, 2026-12-02): kept pairs whose two sessions are both still there.
        const relatedOnDisk = (userDataDir: string, id: string): number => {
            const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')) as {
                workspaces?: { sessions?: { id: string }[] }[]
                sessionRelations?: SessionRelation[]
            }
            const live = new Set((config.workspaces ?? []).flatMap(w => (w.sessions ?? []).map(s => s.id)))
            return (config.sessionRelations ?? []).filter(r =>
                !r.dismissed && r.from !== r.to && live.has(r.from) && live.has(r.to) && (r.from === id || r.to === id)
            ).length
        }
        const dialog = (p: Page) => p.locator('[data-related-list]')
        const row = (p: Page, id: string) => dialog(p).locator(`[data-related-row="${id}"]`)
        const inGroup = (p: Page, group: string, id: string) =>
            dialog(p).locator(`[data-related-group="${group}"] [data-related-row="${id}"]`)

        // --- Nothing related yet: the button is there anyway, to add one ------
        await activateSession(page, LEAD_NAME)
        await expect.poll(() => relatedOnDisk(ctx!.userDataDir, LEAD)).toBe(0)
        await openMapAround(page, LEAD)
        await expect(dialog(page).locator('[data-related-empty]')).toBeVisible()
        await page.screenshot({ path: path.join(shots, 'related-list-empty.png') })
        await page.keyboard.press('Escape')
        await expect(dialog(page)).toBeHidden()

        // --- The API records what LEAD's agent opens and first works in -------
        // A request that does not say who it is, or names nothing, relates nothing.
        expect((await api('GET', `/v1/sessions/${SHELL}/output`)).status).toBe(200)
        expect((await api('GET', `/v1/sessions/${SHELL}/output`, undefined, 'no-such-session')).status).toBe(200)
        // Only looking does not relate either (fb-1117): LEAD reads, waits on and focuses SHELL —
        // SHELL gets the AI mark, but no pair, so a lead that checked on it is not its parent.
        expect((await api('GET', `/v1/sessions/${SHELL}/output`, undefined, LEAD)).status).toBe(200)
        expect((await api('POST', `/v1/sessions/${SHELL}/wait`, { timeoutMs: 3_000, quietMs: 300 }, LEAD)).status).toBe(200)
        expect((await api('POST', `/v1/sessions/${SHELL}/focus`, {}, LEAD)).status).toBe(200)
        await activateSession(page, LEAD_NAME)
        expect(relationsOnDisk(ctx.userDataDir)).toEqual([])

        const opened = await api<{ session: { id: string } }>(
            'POST',
            '/v1/sessions',
            { path: folder, name: 'worker: unit tests', command: `${AGENT} --work-ms 600000`, prompt: 'write the unit tests for related sessions' },
            LEAD
        )
        expect(opened.status, JSON.stringify(opened.json)).toBe(200)
        const worker = opened.json.session.id

        expect((await api('POST', `/v1/sessions/${TALK}/input`, { text: AGENT }, LEAD)).status).toBe(200)
        await api('POST', `/v1/sessions/${TALK}/wait`, { timeoutMs: 20_000 }, LEAD)
        expect((await api('POST', `/v1/sessions/${TALK}/input`, { text: 'ASK' }, LEAD)).status).toBe(200)
        // decision 0020: typing into TALK is reaching it, not relating to it
        await expect.poll(() => relatedOnDisk(ctx!.userDataDir, LEAD), { timeout: 10_000 }).toBe(1)
        expect(relationsOnDisk(ctx.userDataDir).some(r => r.from === TALK || r.to === TALK)).toBe(false)
        // LEAD says it leads TALK with the relation API
        expect((await api('POST', `/v1/sessions/${LEAD}/relations`, { child: TALK })).status).toBe(201)
        await expect.poll(() => relatedOnDisk(ctx!.userDataDir, LEAD), { timeout: 10_000 }).toBe(2)
        expect(relationsOnDisk(ctx.userDataDir).some(r => r.from === SHELL || r.to === SHELL)).toBe(false)

        // --- The dialog: groups, kinds, state, last line, memo, talk badge ----
        await openMapAround(page, LEAD)
        await expect(dialog(page).locator('[data-related-group="fromHere"] [data-related-row]')).toHaveCount(2)
        await expect(row(page, worker)).toHaveAttribute('data-related-kind', 'opened')
        await expect(row(page, TALK)).toHaveAttribute('data-related-kind', 'manual')
        await expect(row(page, TALK).locator('[data-talk-badge]')).toBeVisible()
        await expect(row(page, worker).locator('[data-talk-badge]')).toHaveCount(0)
        await expect(row(page, TALK).locator('[data-related-state]')).toHaveAttribute('data-related-state', 'awaiting', { timeout: 15_000 })
        await expect(row(page, worker).locator('[data-related-state]')).toHaveAttribute('data-related-state', 'busy', { timeout: 15_000 })
        await expect(row(page, TALK).locator('[data-related-memo]')).toContainText(TALK_MEMO)
        await expect(row(page, worker).locator('[data-related-last-line]')).not.toHaveText('', { timeout: 10_000 })

        // --- Added by hand: it goes below the session whose dialog it was added in ---
        await dialog(page).locator('[data-related-add-input]').fill('solhun')
        await dialog(page).locator(`[data-related-candidate="${SITE}"]`).click()
        await expect(inGroup(page, 'fromHere', SITE)).toBeVisible()
        await expect.poll(() => relatedOnDisk(ctx!.userDataDir, LEAD)).toBe(3)
        // A prompt longer than the terminal wraps; the line reads whole, not as its last fragment.
        await expect(row(page, SITE).locator('[data-related-last-line]')).toContainText(path.basename(folder), { timeout: 10_000 })
        await page.waitForTimeout(2500) // one refresh of state and last lines after the add
        await page.screenshot({ path: path.join(shots, 'related-list-after.png') })
        await page.keyboard.press('Escape')
        await page.screenshot({ path: path.join(shots, 'header-single-after.png') })

        const pairs = (list: SessionRelation[]) => list.filter(r => !r.dismissed).map(r => `${r.from}>${r.to}:${r.kind}`).sort()
        expect(pairs(relationsOnDisk(ctx.userDataDir))).toEqual(
            [`${LEAD}>${worker}:opened`, `${LEAD}>${TALK}:manual`, `${LEAD}>${SITE}:manual`].sort()
        )

        // --- Click one: go there the way a sidebar click does; it sees LEAD ---
        await openMapAround(page, LEAD)
        await row(page, worker).locator('[data-related-open]').click()
        await expect(dialog(page)).toBeHidden()
        await expect.poll(() => relatedOnDisk(ctx!.userDataDir, worker)).toBe(1)
        await openMapAround(page, worker)
        await expect(inGroup(page, 'toHere', LEAD)).toBeVisible()
        await page.waitForTimeout(500)
        await page.screenshot({ path: path.join(shots, 'related-list-opened-by.png') })
        await page.keyboard.press('Escape')

        // --- Tick up to three: side by side, this session in the first pane ---
        await activateSession(page, LEAD_NAME)
        await openMapAround(page, LEAD)
        // A fourth related session, so the cap of three picks has something to stop.
        await dialog(page).locator('[data-related-add-input]').fill('zsh')
        await dialog(page).locator(`[data-related-candidate="${SHELL}"]`).click()
        await expect(inGroup(page, 'fromHere', SHELL)).toBeVisible()
        const openSplit = dialog(page).locator('[data-related-open-split]')
        await expect(openSplit).toBeDisabled()
        for (const id of [TALK, SITE, worker]) await row(page, id).locator('[data-related-select]').check()
        await expect(row(page, SHELL).locator('[data-related-select]')).toBeDisabled()
        await expect(openSplit).toBeEnabled()
        await page.waitForTimeout(2500) // one refresh of state and last lines after the add
        await page.screenshot({ path: path.join(shots, 'related-list-select.png') })
        await openSplit.click()
        const slots = () => page.locator('[data-terminal-slot]').evaluateAll(els => els.map(el => el.getAttribute('data-terminal-slot')))
        await expect.poll(slots).toEqual([LEAD, TALK, SITE, worker])
        await expect.poll(() => relatedOnDisk(ctx!.userDataDir, LEAD)).toBe(4)
        await expect.poll(() => relatedOnDisk(ctx!.userDataDir, TALK)).toBe(1)
        await expect.poll(() => relatedOnDisk(ctx!.userDataDir, SITE)).toBe(1)
        await page.waitForTimeout(800)
        await page.screenshot({ path: path.join(shots, 'header-split-after.png') })

        // --- Removed by hand, and the relation API cannot put it back --------
        await openMapAround(page, TALK)
        await expect(inGroup(page, 'toHere', LEAD)).toBeVisible()
        await dialog(page).locator(`[data-related-remove="${LEAD}"]`).click()
        await expect(row(page, LEAD)).toHaveCount(0)
        await page.keyboard.press('Escape')
        expect((await api('GET', `/v1/sessions/${TALK}/output`, undefined, LEAD)).status).toBe(200)
        expect((await api('POST', `/v1/sessions/${LEAD}/relations`, { child: TALK })).status).toBe(409)
        await page.waitForTimeout(500)
        await expect.poll(() => relatedOnDisk(ctx!.userDataDir, TALK)).toBe(0)

        // --- An agent closes one: gone from the list and from disk ------------
        expect((await api('DELETE', `/v1/sessions/${worker}`)).status).toBe(200)
        await expect.poll(() => pairs(relationsOnDisk(ctx!.userDataDir))).toEqual([`${LEAD}>${SHELL}:manual`, `${LEAD}>${SITE}:manual`].sort())
        expect(relationsOnDisk(ctx.userDataDir).some(r => r.from === worker || r.to === worker)).toBe(false)
        expect(ctx.pageErrors).toEqual([])

        // --- Restart: the list comes back from disk ---------------------------
        // Not closeApp: it deletes userData, which the relaunch below reads.
        const userDataDir = ctx.userDataDir
        temps.push(userDataDir)
        await ctx.app.close()
        ctx = undefined

        relaunched = await electron.launch({
            args: [path.join(REPO_ROOT, 'out/main/index.js')],
            env: {
                ...process.env,
                CLIMANGER_TEST_USERDATA: userDataDir,
                CLIMANGER_TERM_DEBUG: '1',
                CLIMANGER_TEST_HEADLESS: '1',
                ...env
            } as Record<string, string>
        })
        const page2 = await relaunched.firstWindow()
        await page2.locator(`[data-session-item="${LEAD}"]`).waitFor({ timeout: 30_000 })
        await activateSession(page2, LEAD_NAME)
        await openMapAround(page2, LEAD)
        await expect(inGroup(page2, 'fromHere', SITE)).toBeVisible({ timeout: 10_000 })
        await expect(inGroup(page2, 'fromHere', SHELL)).toBeVisible()
        await expect(dialog(page2).locator('[data-related-row]')).toHaveCount(2)
        await page2.keyboard.press('Escape')

        // --- The user deletes the other one from the sidebar: gone at once ----
        const siteRow = page2.locator(`[data-session-item="${SITE}"]`)
        await siteRow.hover()
        await siteRow.getByTitle('Delete session').click()
        await expect(siteRow).toHaveCount(0)
        await expect.poll(() => relatedOnDisk(userDataDir, LEAD)).toBe(1)
        await expect.poll(() => pairs(relationsOnDisk(userDataDir))).toEqual([`${LEAD}>${SHELL}:manual`])
        // and the window drops it too (the header's count used to show this — decision 0017)
        await openMapAround(page2, LEAD)
        await expect(dialog(page2).locator('[data-related-row]')).toHaveCount(1)
        await expect(inGroup(page2, 'fromHere', SHELL)).toBeVisible()
    })
})
