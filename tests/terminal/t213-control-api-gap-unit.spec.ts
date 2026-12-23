import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, TURNS_DEFAULT_LIMIT, TURNS_MAX_LIMIT, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import type { ConversationSnapshot } from '../../src/shared/conversation'
import { DEFAULT_CONTROL_API, type LoopState, type UsageSnapshot } from '../../src/shared/types'

/**
 * T213 — the three read-only gap routes of the Control API, without Electron:
 *   GET /v1/loops · GET /v1/usage · GET /v1/sessions/:id/turns  (+ MCP list_loops · get_usage · read_turns)
 * A real ControlApiService on fake collaborators behind a real ControlApiServer, over real HTTP.
 * The app-level run (a seeded transcript, a real Loop store, the real UsageTracker) is T214.
 */

const SESSION = 's-gap'
const SHELL = 's-shell'
const CONVERSATION = '00000000-0000-4000-8000-000000021300'

const LOOPS: LoopState = {
    projects: [
        { id: 'lp-live', name: 'Live loop', path: '/work/live', sourceWorkspaceId: 'w1', createdAt: 1 },
        { id: 'lp-idle', name: 'Idle loop', path: '/work/idle', sourceWorkspaceId: 'w2', createdAt: 2 }
    ],
    sessions: [{ id: 'ls1', loopProjectId: 'lp-live', terminalId: 'term-live', cliToolName: 'claude', status: 'ready', loopCount: 7, lastLoopAt: Date.UTC(2026, 10, 29, 1, 2, 3), startedAt: 1 }]
}

const T_CLAUDE = Date.UTC(2026, 10, 29, 3, 0, 0)
const T_CODEX = Date.UTC(2026, 10, 29, 2, 0, 0)
const USAGE: UsageSnapshot = {
    claude: {
        fiveHour: { usedPercent: 23.5, resetsAt: 1_800_000_000, windowMinutes: 300, label: '5h' },
        sevenDay: { usedPercent: 41.2, resetsAt: 1_800_100_000, windowMinutes: 10080, label: '7d' },
        contextPercent: 62,
        updatedAt: T_CLAUDE
    },
    codex: { weekly: { usedPercent: 45, resetsAt: 1_800_200_000, windowMinutes: 10080, label: '7d' }, planType: 'pro', updatedAt: T_CODEX }
}

function snapshot(over: Partial<ConversationSnapshot>): ConversationSnapshot {
    return {
        sessionId: SESSION,
        agent: 'claude',
        turns: [],
        totalTurns: 0,
        truncated: false,
        working: false,
        prompt: null,
        queued: [],
        meta: null,
        revision: 1,
        ...over
    }
}

function make(options: { loops?: boolean; usage?: UsageSnapshot | null; read?: ((sessionId: string, limit: number) => Promise<ConversationSnapshot>) | null } = {}) {
    const data: Record<string, unknown> = {
        workspaces: [
            {
                id: 'w1',
                name: 'W1',
                path: '/work/w1',
                sessions: [
                    { id: SESSION, name: 'Agent', cwd: '/work/w1', cliSessionId: CONVERSATION, cliToolName: 'claude' },
                    { id: SHELL, name: 'Shell', cwd: '/work/w1' }
                ]
            }
        ]
    }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
    const calls: Array<[string, number]> = []
    const quiet = new Proxy({}, { get: () => () => false })
    const deps = {
        store,
        terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: (id: string) => id === 'term-live' || id === SESSION, isAlive: (id: string) => id === 'term-live' || id === SESSION }),
        mirror: new Proxy({ lastOutputAt: () => 0 }, { get: (target, key) => (key in target ? (target as Record<string | symbol, unknown>)[key] : () => false) }),
        broadcast: () => {},
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists: quiet,
        ...(options.loops === false ? {} : { loops: () => LOOPS }),
        ...(options.usage === null ? {} : { usage: () => options.usage ?? USAGE }),
        ...(options.read === null
            ? {}
            : {
                  conversationSnapshot: (id: string, limit: number) => {
                      calls.push([id, limit])
                      return options.read ? options.read(id, limit) : Promise.resolve(snapshot({}))
                  }
              })
    } as unknown as ControlApiDeps
    return { service: new ControlApiService(deps), calls, data }
}

async function serve(service: ControlApiService) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t213-'))
    // the server keeps its token in the store: a store that forgets would not know its own token
    const kept: Record<string, unknown> = {}
    const server = new ControlApiServer({ service, store: { get: (key: string) => kept[key], set: (key: string, value: unknown) => void (kept[key] = value) }, appVersion: 't213', homeDir: home })
    const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    expect(state.running, state.error).toBe(true)
    const call = async (route: string, auth = true) => {
        const res = await fetch(state.url + route, { headers: auth ? { Authorization: `Bearer ${state.token}`, 'X-Client-Name': 't213' } : {} })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
    const stop = async () => {
        await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
        fs.rmSync(home, { recursive: true, force: true })
    }
    return { call, stop }
}

test.describe('T213 Control API gap routes', () => {
    test('GET /v1/loops: projects with id, name, cwd, running — a live terminal is what makes one run', async () => {
        const { service } = make()
        const { call, stop } = await serve(service)
        try {
            expect((await call('/v1/loops', false)).status).toBe(401)
            const res = await call('/v1/loops')
            expect(res.status).toBe(200)
            expect(res.json).toEqual({
                projects: [
                    { id: 'lp-live', name: 'Live loop', cwd: '/work/live', running: true, status: 'ready', loopCount: 7, lastLoopAt: '2026-11-29T01:02:03.000Z', problem: null },
                    { id: 'lp-idle', name: 'Idle loop', cwd: '/work/idle', running: false, status: null, loopCount: 0, lastLoopAt: null, problem: null }
                ]
            })
            // a loop session whose terminal is gone is not running (an attach cron would fail on it)
            const gone = make().service
            ;(gone as unknown as { deps: ControlApiDeps }).deps.terminals.isAlive = () => false
            expect(gone.listLoops().projects.map((p) => p.running)).toEqual([false, false])
            // nothing leaks: no prompt, no terminal id
            expect(JSON.stringify(res.json)).not.toContain('term-live')
        } finally {
            await stop()
        }
    })

    test('GET /v1/usage: the phone conversion of the app reading, ISO times, no agent-swap', async () => {
        const { service } = make()
        const { call, stop } = await serve(service)
        try {
            expect((await call('/v1/usage', false)).status).toBe(401)
            const res = await call('/v1/usage')
            expect(res.status).toBe(200)
            expect(res.json).toEqual({
                claude: {
                    fiveHour: { usedPercent: 23.5, resetsAt: new Date(1_800_000_000_000).toISOString() },
                    sevenDay: { usedPercent: 41.2, resetsAt: new Date(1_800_100_000_000).toISOString() },
                    updatedAt: new Date(T_CLAUDE).toISOString()
                },
                codex: { weekly: { usedPercent: 45, resetsAt: new Date(1_800_200_000_000).toISOString() }, updatedAt: new Date(T_CODEX).toISOString() },
                updatedAt: new Date(T_CLAUDE).toISOString()
            })
            expect(res.json).not.toHaveProperty('agentSwap')
            // nothing read yet: nulls, not an error
            const empty = make({ usage: {} })
            const none = await serve(empty.service)
            try {
                expect((await none.call('/v1/usage')).json).toEqual({ claude: null, codex: null, updatedAt: null })
            } finally {
                await none.stop()
            }
        } finally {
            await stop()
        }
    })

    test('GET /v1/sessions/:id/turns: the last N turns as the Chat reads them; limit default 20, max 200', async () => {
        const turns = [
            { role: 'user' as const, ts: '2026-11-29T00:00:00.000Z', parts: [{ kind: 'text' as const, text: 'hello' }] },
            { role: 'assistant' as const, ts: '2026-11-29T00:00:01.000Z', parts: [{ kind: 'text' as const, text: 'hi there' }] }
        ]
        const { service, calls } = make({ read: async () => snapshot({ turns, totalTurns: 41, truncated: true, working: true }) })
        const { call, stop } = await serve(service)
        try {
            expect((await call(`/v1/sessions/${SESSION}/turns`, false)).status).toBe(401)
            const res = await call(`/v1/sessions/${SESSION}/turns`)
            expect(res.status).toBe(200)
            expect(res.json).toMatchObject({ agent: 'claude', conversationId: CONVERSATION, total: 41, truncated: true, working: true, turns })
            expect(res.json.session).toMatchObject({ id: SESSION, aiControlled: true })
            expect(calls.at(-1)).toEqual([SESSION, TURNS_DEFAULT_LIMIT])
            expect(TURNS_DEFAULT_LIMIT).toBe(20)

            await call(`/v1/sessions/${SESSION}/turns?limit=5`)
            expect(calls.at(-1)).toEqual([SESSION, 5])
            await call(`/v1/sessions/${SESSION}/turns?limit=9999`)
            expect(calls.at(-1)).toEqual([SESSION, TURNS_MAX_LIMIT])
            expect(TURNS_MAX_LIMIT).toBe(200)

            const before = calls.length
            for (const bad of ['0', '-3', '1.5', 'abc']) {
                const refused = await call(`/v1/sessions/${SESSION}/turns?limit=${bad}`)
                expect(refused.status, bad).toBe(400)
                expect(refused.json.error.code, bad).toBe('bad_request')
            }
            expect(calls.length).toBe(before)
            expect((await call('/v1/sessions/nope/turns')).status).toBe(404)
        } finally {
            await stop()
        }
    })

    test('turns: no conversation is 404 no_conversation; a file not written yet and an unreadable one say so', async () => {
        const cases: Array<[Partial<ConversationSnapshot>, number, string]> = [
            [{ agent: null, unavailable: 'no-conversation' }, 404, 'no_conversation'],
            [{ unavailable: 'not-found' }, 404, 'conversation_not_found'],
            [{ unavailable: 'read-failed' }, 500, 'read_failed']
        ]
        for (const [over, status, code] of cases) {
            const { service } = make({ read: async () => snapshot(over) })
            const { call, stop } = await serve(service)
            try {
                const res = await call(`/v1/sessions/${SESSION}/turns`)
                expect([res.status, res.json.error.code], code).toEqual([status, code])
            } finally {
                await stop()
            }
        }
    })

    test('a build without the collaborators answers 503 unavailable, not a crash', async () => {
        const { service } = make({ loops: false, usage: null, read: null })
        const { call, stop } = await serve(service)
        try {
            for (const route of ['/v1/loops', '/v1/usage', `/v1/sessions/${SESSION}/turns`]) {
                const res = await call(route)
                expect([res.status, res.json.error.code], route).toEqual([503, 'unavailable'])
            }
        } finally {
            await stop()
        }
    })

    test('MCP: list_loops, get_usage and read_turns are listed and return the same JSON', async () => {
        const { service } = make({ read: async () => snapshot({ totalTurns: 3 }) })
        const rpc = async (method: string, params?: unknown) => {
            const out = await handleMcpBody(service, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), 't213', 't213', new AbortController().signal)
            return out as { result?: { tools?: Array<{ name: string; inputSchema: { required?: string[] } }>; content?: Array<{ text: string }>; isError?: boolean } } | null
        }
        const listed = (await rpc('tools/list'))?.result?.tools ?? []
        for (const name of ['list_loops', 'get_usage', 'read_turns']) expect(listed.map((t) => t.name), name).toContain(name)
        expect(listed.find((t) => t.name === 'read_turns')?.inputSchema.required).toEqual(['session_id'])

        const text = async (name: string, args: Record<string, unknown> = {}) => {
            const out = await rpc('tools/call', { name, arguments: args })
            return { isError: out?.result?.isError === true, body: JSON.parse(out?.result?.content?.[0]?.text ?? 'null') }
        }
        expect((await text('list_loops')).body).toEqual(service.listLoops())
        expect((await text('get_usage')).body).toEqual(service.getUsage())
        const turns = await text('read_turns', { session_id: SESSION, limit: 2 })
        expect(turns.isError).toBe(false)
        expect(turns.body).toMatchObject({ agent: 'claude', conversationId: CONVERSATION, total: 3 })
    })
})
