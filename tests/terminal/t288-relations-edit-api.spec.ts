import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, chooseSidebarView, LaunchResult } from './helpers'

/**
 * T288 — decision 0020: reaching a session is not a relation. Typing into a session through the
 * API relates nothing; a relation comes from opening a session, a fork, a hand-over, the person's
 * hand, or the relation API itself (`POST /v1/sessions/:id/relations`, `DELETE …/relations/:other`,
 * MCP `add_session_relation` / `remove_session_relation`). The sidebar no longer marks a session
 * that opened others with a crown — a lead is shown by its role (decision 0015).
 */

interface Discovery {
    url: string
    mcpUrl: string
    token: string
}
interface StoredRelation {
    from: string
    to: string
    kind: string
    at: number
    dismissed?: boolean
}

const LEAD = 's-lead'
const WORKER = 's-worker'
const IDLE = 's-idle'
const GRAND = 's-grand'
const GONE = 's-gone'
const HAND = 's-hand'
const THREAD = 's-thread'

test.describe('T288 relation edit API', () => {
    let ctx: LaunchResult | undefined
    const dirs: string[] = []
    const dir = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        dirs.push(made)
        return made
    }
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const made of dirs.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('input relates nothing; the relation API adds, refuses and removes; no crown', async () => {
        const home = dir('climanger-t288-home-')
        const folder = dir('climanger-t288-ws-')
        ctx = await launchAppWithWorkspaces(
            [
                {
                    id: 'ws-t288',
                    name: 'T288WS',
                    path: folder,
                    sessions: [LEAD, WORKER, IDLE, GRAND, GONE, HAND, THREAD].map((id) => ({ id, name: id.toUpperCase() }))
                }
            ],
            {
                settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
                env: { CLIMANAGER_HOME: home },
                // The person removed LEAD → GONE by hand: the API must not put it back. LEAD → HAND the person
                // dragged in, LEAD → THREAD is a reply thread: the API must not take those apart (decision 0007's rule).
                config: {
                    sessionRelations: [
                        { from: LEAD, to: GONE, kind: 'manual', at: 100, dismissed: true },
                        { from: LEAD, to: HAND, kind: 'manual', at: 200 },
                        { from: LEAD, to: THREAD, kind: 'opened', at: 300, anchor: { turnTs: null, turnIndex: 1 } }
                    ]
                }
            }
        )
        const { page, userDataDir } = ctx
        const discoveryPath = path.join(home, 'control-api.json')
        await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
        const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf-8')) as Discovery
        const api = async <T = any>(method: string, route: string, body?: unknown, caller?: string): Promise<{ status: number; json: T }> => {
            const res = await fetch(discovery.url + route, {
                method,
                headers: {
                    Authorization: `Bearer ${discovery.token}`,
                    'Content-Type': 'application/json',
                    'X-Client-Name': 't288',
                    ...(caller ? { 'X-Caller-Session': caller } : {})
                },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            const text = await res.text()
            return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
        }
        const config = (): { sessionRelations?: StoredRelation[]; workspaces: Array<{ sessions: Array<{ id: string; aiControl?: unknown }> }> } =>
            JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
        const pairs = (): string[] =>
            (config().sessionRelations ?? []).map((r) => `${r.from}>${r.to}:${r.kind}${r.dismissed ? ':dismissed' : ''}`).sort()
        const sessionOnDisk = (id: string) => config().workspaces.flatMap((w) => w.sessions).find((s) => s.id === id)
        await page.locator(`[data-session-item="${WORKER}"]`).first().waitFor({ timeout: 15_000 })

        // --- 1. typing into a session is reaching it, not relating to it ----------------------
        const typed = await api('POST', `/v1/sessions/${WORKER}/input`, { text: 'true' }, LEAD)
        expect(typed.status, JSON.stringify(typed.json)).toBe(200)
        expect(sessionOnDisk(WORKER)?.aiControl).toBeTruthy() // access and the AI mark are unchanged
        await page.waitForTimeout(500)
        expect(pairs()).toEqual([`${LEAD}>${GONE}:manual:dismissed`, `${LEAD}>${HAND}:manual`, `${LEAD}>${THREAD}:opened`])

        // --- 2. opening a session still relates them; the opener wears no crown ---------------
        const opened = await api<{ session: { id: string; openedBy: string | null } }>('POST', '/v1/sessions', { path: folder, name: 'T288CHILD' }, LEAD)
        expect(opened.status, JSON.stringify(opened.json)).toBe(200)
        const childId = opened.json.session.id
        expect(opened.json.session.openedBy).toBe(LEAD)
        await expect.poll(pairs).toContain(`${LEAD}>${childId}:opened`)
        const leadApi = (await api<{ orchestrator: unknown }>('GET', `/v1/sessions/${LEAD}`)).json
        expect(leadApi.orchestrator).toBeTruthy() // kept one more release, deprecated
        const leadRow = page.locator(`[data-session-item="${LEAD}"]`).first()
        await page.locator(`[data-session-item="${childId}"]`).first().waitFor({ timeout: 10_000 })
        await page.waitForTimeout(500)
        await expect(leadRow).not.toHaveAttribute('data-session-role', 'master')
        await expect(page.locator('[data-master-icon]')).toHaveCount(0)

        // --- 3. the relation API: LEAD takes IDLE under it ------------------------------------
        const added = await api<{ added: boolean; relations: Array<{ sessionId: string; kind: string; direction: string }> }>(
            'POST', `/v1/sessions/${LEAD}/relations`, { child: IDLE }
        )
        expect(added.status, JSON.stringify(added.json)).toBe(201)
        expect(added.json.added).toBe(true)
        expect(added.json.relations).toContainEqual(expect.objectContaining({ sessionId: IDLE, kind: 'manual', direction: 'outgoing' }))
        expect(pairs()).toContain(`${LEAD}>${IDLE}:manual`)
        expect(config().sessionRelations?.find((r) => r.to === IDLE)).toMatchObject({ source: 'api' })
        expect(sessionOnDisk(IDLE)?.aiControl).toBeUndefined() // an edit, not a touch: no AI mark

        // the sidebar follows without a reload
        await chooseSidebarView(page, 'tree')
        const idleRow = page.locator(`[data-testid="session-tree-rows"] [data-session-item="${IDLE}"]`)
        await expect(idleRow).toHaveAttribute('data-tree-depth', '1', { timeout: 10_000 })

        // again, or the other way round: nothing new
        const again = await api<{ added: boolean }>('POST', `/v1/sessions/${LEAD}/relations`, { child: IDLE })
        expect(again.status).toBe(200)
        expect(again.json.added).toBe(false)
        const reverse = await api<{ added: boolean }>('POST', `/v1/sessions/${IDLE}/relations`, { child: LEAD })
        expect(reverse.status).toBe(200)
        expect(reverse.json.added).toBe(false)

        // --- 4. refusals store nothing -----------------------------------------------------
        expect((await api('POST', `/v1/sessions/${IDLE}/relations`, { child: GRAND })).status).toBe(201)
        const before = pairs()
        const loop = await api<{ error: { code: string } }>('POST', `/v1/sessions/${GRAND}/relations`, { child: LEAD })
        expect(loop.status).toBe(409)
        expect(loop.json.error.code).toBe('would_loop')
        const self = await api('POST', `/v1/sessions/${LEAD}/relations`, { child: LEAD })
        expect(self.status).toBe(400)
        expect((await api('POST', `/v1/sessions/${LEAD}/relations`, {})).status).toBe(400)
        expect((await api('POST', `/v1/sessions/${LEAD}/relations`, { child: 'no-such' })).status).toBe(404)
        expect((await api('POST', '/v1/sessions/no-such/relations', { child: LEAD })).status).toBe(404)
        const removedByUser = await api<{ error: { code: string } }>('POST', `/v1/sessions/${LEAD}/relations`, { child: GONE })
        expect(removedByUser.status).toBe(409)
        expect(removedByUser.json.error.code).toBe('removed_by_user')
        expect(pairs()).toEqual(before)

        // --- 5. DELETE leaves no marker, so the API can add the pair again ---------------------
        const deleted = await api<{ removed: boolean }>('DELETE', `/v1/sessions/${LEAD}/relations/${IDLE}`)
        expect(deleted.status).toBe(200)
        expect(deleted.json.removed).toBe(true)
        expect(pairs().some((p) => p.startsWith(`${LEAD}>${IDLE}`))).toBe(false)
        await expect(idleRow).not.toHaveAttribute('data-tree-depth', '1', { timeout: 10_000 })
        expect((await api<{ removed: boolean }>('DELETE', `/v1/sessions/${LEAD}/relations/${IDLE}`)).json.removed).toBe(false)
        // the person's removal stays a removal
        expect((await api<{ removed: boolean }>('DELETE', `/v1/sessions/${LEAD}/relations/${GONE}`)).json.removed).toBe(false)
        expect(pairs()).toContain(`${LEAD}>${GONE}:manual:dismissed`)
        expect((await api('POST', `/v1/sessions/${LEAD}/relations`, { child: IDLE })).status).toBe(201)

        // --- 5b. the API takes apart only what the API made ------------------------------------
        const hand = await api<{ error: { code: string } }>('DELETE', `/v1/sessions/${HAND}/relations/${LEAD}`)
        expect(hand.status).toBe(409)
        expect(hand.json.error.code).toBe('added_by_user')
        const thread = await api<{ error: { code: string } }>('DELETE', `/v1/sessions/${LEAD}/relations/${THREAD}`)
        expect(thread.status).toBe(409)
        expect(thread.json.error.code).toBe('reply_thread')
        expect(pairs()).toEqual(expect.arrayContaining([`${LEAD}>${HAND}:manual`, `${LEAD}>${THREAD}:opened`]))
        // the pair the API's open made is the API's
        expect((await api<{ removed: boolean }>('DELETE', `/v1/sessions/${childId}/relations/${LEAD}`)).json.removed).toBe(true)
        expect(pairs().some((p) => p.includes(childId))).toBe(false)

        // --- 6. MCP: the same edit ----------------------------------------------------------
        const rpc = async (name: string, args: Record<string, unknown>): Promise<any> => {
            const res = await fetch(discovery.mcpUrl, {
                method: 'POST',
                headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'X-Client-Name': 't288-mcp' },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
            })
            return JSON.parse(await res.text()).result
        }
        // GRAND still hangs under LEAD › IDLE here, so putting LEAD under it is a loop
        expect((await rpc('add_session_relation', { session_id: GRAND, child_id: LEAD })).isError).toBe(true)
        const mcpAdd = await rpc('add_session_relation', { session_id: WORKER, child_id: GRAND })
        expect(mcpAdd.isError ?? false).toBe(false)
        expect(JSON.parse(mcpAdd.content[0].text).added).toBe(true)
        expect(pairs()).toContain(`${WORKER}>${GRAND}:manual`)
        expect((await rpc('remove_session_relation', { session_id: LEAD, other_id: HAND })).isError).toBe(true)
        const mcpRemove = await rpc('remove_session_relation', { session_id: GRAND, other_id: WORKER })
        expect(JSON.parse(mcpRemove.content[0].text).removed).toBe(true)
        expect(pairs().some((p) => p.startsWith(`${WORKER}>${GRAND}`))).toBe(false)
    })
})
