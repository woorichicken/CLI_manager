import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, activateSession, resizeMainWindow, LaunchResult } from './helpers'

/**
 * T561 — checklist items as work (bots plan PR 1, 2026-12-17), in the app: a lead session makes an
 * item for a bot and one for a worker session through REST and MCP and puts a question on it
 * (needs_you, two quick replies). The header chip gets its amber dot, the panel shows the question,
 * a click on a quick reply answers it — config.json holds the answer and status working, the dot
 * goes, and GET /v1/checklist-items?status=needs_you is empty. Assign… gives an item to a bot from
 * the panel. Judged at the ends: the API's answers, the DOM and config.json.
 * T561_SHOTS=<folder> saves the panel before and after the answer.
 */

const LEAD = 's-t561-lead'
const WORKER = 's-t561-worker'

interface Discovery {
    url: string
    token: string
}

interface StoredItem {
    text: string
    assignee?: { kind: string; name?: string; id?: string }
    status?: string
    doneMeans?: string
    ask?: { text: string; replies: string[]; by?: string }
    answer?: { text: string; client: string }
}

const chip = (page: Page) => page.getByTestId('checklist-chip')
const panel = (page: Page) => page.getByTestId('checklist-panel')
const row = (page: Page, text: string) =>
    panel(page).locator('li[data-checklist-item]').filter({ has: page.getByTestId('checklist-item-text').getByText(text, { exact: true }) })

test.describe('T561 bot items in the header', () => {
    let ctx: LaunchResult | undefined
    const temps: string[] = []
    const tempDir = (prefix: string): string => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(dir)
        return dir
    }

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('a lead assigns items and asks; the user answers with a quick reply in the panel', async () => {
        const homeDir = tempDir('climanager-t561-home-')
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-t561', name: 'T561WS', path: tempDir('climanager-t561-ws-'), sessions: [{ id: LEAD, name: 'T561 lead' }, { id: WORKER, name: 'T561 worker' }] }],
            { settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false }, env: { CLIMANAGER_HOME: homeDir } }
        )
        const { app, page } = ctx
        const shots = process.env.T561_SHOTS
        if (shots) fs.mkdirSync(shots, { recursive: true })
        await resizeMainWindow(app, 1280, 800)
        await activateSession(page, 'T561 lead')

        const discoveryPath = path.join(homeDir, 'control-api.json')
        await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
        const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf-8')) as Discovery
        const api = async <T = unknown>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
            const res = await fetch(discovery.url + route, {
                method,
                headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't561', 'X-Caller-Session': LEAD },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            const text = await res.text()
            return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
        }
        const mcp = async (name: string, args: Record<string, unknown>) =>
            (await api<{ result: { content: Array<{ text: string }>; isError?: boolean } }>('POST', '/mcp', {
                jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args }
            })).json.result
        const stored = (): StoredItem[] => {
            const config = JSON.parse(fs.readFileSync(path.join(ctx!.userDataDir, 'config.json'), 'utf-8'))
            return (config.checklists ?? []).flatMap((c: { items: StoredItem[] }) => c.items)
        }
        const storedItem = (text: string): StoredItem | undefined => stored().find((i) => i.text === text)

        // --- REST: items as objects, a bot assignee and what done means -------------
        const made = await api<{ checklist: { id: string } }>('POST', '/v1/checklists', {
            title: 'v1.53 release',
            items: ['Write release notes', { text: 'Build & notarize', assignee: 'bot:release-bot', doneMeans: 'Both DMGs notarized\nand stapled' }]
        })
        expect(made.status).toBe(201)
        await expect.poll(() => storedItem('Build & notarize')?.assignee).toEqual({ kind: 'bot', name: 'release-bot' })
        expect(storedItem('Build & notarize')?.doneMeans).toBe('Both DMGs notarized\nand stapled')
        expect((await api('POST', '/v1/checklists/v1.53%20release/items/1', { assignee: 'session:s-gone' })).status).toBe(404)
        expect((await api('POST', '/v1/checklists/v1.53%20release/items/1', { status: 'needs_you' })).json).toMatchObject({ error: { code: 'ask_required' } })

        // --- MCP: the worker gets item 1, then the lead asks on it ------------------
        expect((await mcp('checklist_set_item', { checklist: 'v1.53 release', item: 1, assignee: `session:${WORKER}`, status: 'working' })).isError).toBeFalsy()
        expect((await mcp('checklist_ask', { checklist: 'v1.53 release', item: 1, text: 'Which channel do the notes go to?', replies: ['Stable', 'Beta'] })).isError).toBeFalsy()
        await expect.poll(() => storedItem('Write release notes')?.status).toBe('needs_you')
        expect(storedItem('Write release notes')?.ask).toMatchObject({ replies: ['Stable', 'Beta'], by: LEAD })
        expect((await api<{ items: unknown[] }>('GET', '/v1/checklist-items?status=needs_you')).json.items).toHaveLength(1)

        // --- The header: amber dot, the panel shows the question ---------------------
        await expect(page.getByTestId('checklist-chip-needs-you')).toBeVisible()
        await expect(chip(page)).toHaveAttribute('title', /1 needs you/)
        await chip(page).click()
        await expect(panel(page)).toBeVisible()
        const asked = row(page, 'Write release notes')
        await expect(asked).toHaveAttribute('data-item-status', 'needs_you')
        await expect(asked.getByTestId('checklist-item-ask-text')).toHaveText('Which channel do the notes go to?')
        await expect(asked.getByTestId('checklist-item-assignee')).toHaveText('T561 worker')
        await expect(asked.getByTestId('checklist-item-status')).toHaveText('Needs you')
        const bot = row(page, 'Build & notarize')
        await expect(bot.getByTestId('checklist-item-assignee')).toHaveAttribute('data-assignee', 'bot:release-bot')
        await bot.getByTestId('checklist-item-done-means-toggle').click()
        await expect(bot.getByTestId('checklist-item-done-means')).toHaveText('Both DMGs notarized\nand stapled')
        if (shots) await panel(page).screenshot({ path: path.join(shots, 't561-asked.png') })

        // --- Quick reply → answer stored, status working, nothing needs you ---------
        await asked.getByTestId('checklist-item-reply').filter({ hasText: 'Beta' }).click()
        await expect.poll(() => storedItem('Write release notes')?.answer).toMatchObject({ text: 'Beta', client: 'app' })
        expect(storedItem('Write release notes')?.status).toBe('working')
        expect((await api<{ items: unknown[] }>('GET', '/v1/checklist-items?status=needs_you')).json.items).toHaveLength(0)
        await expect(asked).toHaveAttribute('data-item-status', 'working')
        await expect(asked.getByTestId('checklist-item-ask')).toHaveCount(0)
        await expect(asked.getByTestId('checklist-item-answer')).toHaveText('Answered: Beta')
        await expect(page.getByTestId('checklist-chip-needs-you')).toHaveCount(0)
        if (shots) await panel(page).screenshot({ path: path.join(shots, 't561-answered.png') })

        // --- Assign… from the panel: a bot by name -----------------------------------
        const notes = row(page, 'Write release notes')
        await notes.click({ button: 'right' })
        await notes.getByTestId('checklist-item-assign-bot').fill('Docs Bot')
        await expect(notes.getByTestId('checklist-item-assign-save')).toBeDisabled()
        await notes.getByTestId('checklist-item-assign-bot').fill('docs-bot')
        await notes.getByTestId('checklist-item-assign-save').click()
        await expect.poll(() => storedItem('Write release notes')?.assignee).toEqual({ kind: 'bot', name: 'docs-bot' })
        await expect(notes.getByTestId('checklist-item-assign')).toHaveCount(0)

        // --- The list across checklists by assignee --------------------------------
        const byBot = await api<{ items: Array<{ text: string; checklistTitle: string; n: number }> }>('GET', '/v1/checklist-items?assignee=bot:docs-bot&open=1')
        expect(byBot.json.items.map((i) => [i.checklistTitle, i.n, i.text])).toEqual([['v1.53 release', 1, 'Write release notes']])
        for (const bad of ['open=tru', 'open=', 'status=', 'status=later', 'assignee=', 'assignee=robot:x']) {
            const answer = await api<{ error: { code: string } }>('GET', `/v1/checklist-items?${bad}`)
            expect(answer.status, bad).toBe(400)
            expect(answer.json, bad).toMatchObject({ error: { code: 'bad_request' } })
        }
        // open=0 is "every item": a canceled one is in it, and out of open=1.
        expect((await api('POST', '/v1/checklists/v1.53%20release/items/2', { status: 'canceled' })).status).toBe(200)
        const texts = async (query: string): Promise<string[]> => {
            const answer = await api<{ items: Array<{ text: string; status: string }> }>('GET', `/v1/checklist-items?${query}`)
            expect(answer.status, query).toBe(200)
            return answer.json.items.map((i) => `${i.text}:${i.status}`)
        }
        expect(await texts('open=0')).toEqual(['Write release notes:working', 'Build & notarize:canceled'])
        expect(await texts('open=false')).toEqual(['Write release notes:working', 'Build & notarize:canceled'])
        expect(await texts('open=1')).toEqual(['Write release notes:working'])
    })
})
