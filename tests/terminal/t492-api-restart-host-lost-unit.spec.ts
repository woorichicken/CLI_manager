import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'

/**
 * T492 — Enter from the Control API in a session the terminal host took down (2026-12-16), without Electron.
 * A real ControlApiService on fake terminals behind a real ControlApiServer, over real HTTP and MCP.
 *
 *  - `hostLost` on the session says Enter starts a new shell; `state` stays `exited`.
 *  - `keys: ["enter"]` (or text that is only a newline) starts it the way Enter in the view does and answers
 *    `restarted: true`; nothing is typed into the old pty.
 *  - Anything else there is refused (`host_lost`) instead of being dropped as the view drops it.
 *  - A shell the person ended with `exit` is not restarted: Enter in the view does not do it either (`exited`).
 *  - Chat (typeForChat) does not restart a shell.
 * The app run (real daemon, SIGKILL, new shell under the new daemon) is T493.
 */

const LOST = 's-lost'
const ENDED = 's-ended'
const LIVE = 's-live'

function make(options: { startSucceeds?: boolean } = {}) {
    const data: Record<string, unknown> = {
        workspaces: [
            {
                id: 'w1',
                name: 'W1',
                path: '/work/w1',
                sessions: [
                    { id: LOST, name: 'Lost', cwd: '/work/w1' },
                    { id: ENDED, name: 'Ended', cwd: '/work/w1' },
                    { id: LIVE, name: 'Live', cwd: '/work/w1' }
                ]
            }
        ]
    }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
    const lost = new Set([LOST])
    const exited = new Set([LOST, ENDED])
    const written: Array<[string, string]> = []
    const starts: string[] = []
    const terminals = Object.assign(new EventEmitter(), {
        events: new EventEmitter(),
        hasTerminal: () => true,
        isHostLost: (id: string) => lost.has(id),
        startNewShell: async (id: string) => {
            starts.push(id)
            if (options.startSucceeds === false) return false
            lost.delete(id)
            exited.delete(id)
            return true
        },
        writeInput: (id: string, input: string) => {
            written.push([id, input])
            return true
        }
    })
    const mirror = new Proxy(
        { lastOutputAt: () => 0, hasExited: (id: string) => exited.has(id), flush: async () => undefined, inputBox: () => null, screen: () => [] as string[], tail: () => [] as string[], size: () => ({ cols: 80, rows: 24 }) },
        { get: (target, key) => (key in target ? (target as Record<string | symbol, unknown>)[key] : () => false) }
    )
    const quiet = new Proxy({}, { get: () => () => false })
    const deps = {
        store,
        terminals,
        mirror,
        broadcast: () => {},
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists: quiet
    } as unknown as ControlApiDeps
    return { service: new ControlApiService(deps), written, starts }
}

async function serve(service: ControlApiService) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t492-'))
    const kept: Record<string, unknown> = {}
    const server = new ControlApiServer({ service, store: { get: (key: string) => kept[key], set: (key: string, value: unknown) => void (kept[key] = value) }, appVersion: 't492', homeDir: home })
    const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    expect(state.running, state.error).toBe(true)
    const call = async (route: string, body?: unknown) => {
        const res = await fetch(state.url + route, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { Authorization: `Bearer ${state.token}`, 'X-Client-Name': 't492', 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
    const stop = async () => {
        await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
        fs.rmSync(home, { recursive: true, force: true })
    }
    return { call, stop }
}

async function refusal(work: Promise<unknown>): Promise<{ status: number; code: string } | null> {
    try {
        await work
        return null
    } catch (error) {
        const e = error as { status?: number; code?: string }
        return { status: e.status ?? 0, code: e.code ?? '' }
    }
}

test.describe('T492 Control API Enter in a host-lost session', () => {
    test('the session list tells a host-lost session from one whose program ended', async () => {
        const { service } = make()
        const byId = Object.fromEntries(service.listSessions({ scope: 'all' }).map((s) => [s.id, s]))
        expect(byId[LOST]).toMatchObject({ state: 'exited', hostLost: true })
        expect(byId[ENDED]).toMatchObject({ state: 'exited', hostLost: false })
        expect(byId[LIVE].hostLost).toBe(false)
    })

    test('keys ["enter"] over HTTP starts a new shell, answers restarted: true and types nothing into the old pty', async () => {
        const { service, written, starts } = make()
        const { call, stop } = await serve(service)
        try {
            expect((await call(`/v1/sessions/${LOST}`)).json).toMatchObject({ state: 'exited', hostLost: true })
            const res = await call(`/v1/sessions/${LOST}/input`, { keys: ['enter'] })
            expect(res.status).toBe(200)
            expect(res.json).toMatchObject({ id: LOST, restarted: true, hostLost: false })
            expect(res.json.state).not.toBe('exited')
            expect(starts).toEqual([LOST])
            expect(written).toEqual([])
            const again = await call(`/v1/sessions/${LOST}/input`, { text: 'echo hi' })
            expect(again.status, 'the new shell takes input as usual').toBe(200)
            expect(again.json.restarted).toBeUndefined()
            expect(written.map(([, data]) => data).join('')).toContain('echo hi')
        } finally {
            await stop()
        }
    })

    test('text that is only a newline is Enter too', async () => {
        for (const input of [{ text: '\r' }, { text: '' }, { text: '\n', submit: false }]) {
            const { service, starts, written } = make()
            const result = await service.sendInput(LOST, input)
            expect(result.restarted, JSON.stringify(input)).toBe(true)
            expect(starts).toEqual([LOST])
            expect(written).toEqual([])
        }
    })

    test('anything but Enter alone is refused with host_lost — nothing is typed or dropped silently', async () => {
        for (const input of [{ text: 'ls' }, { text: 'ls', submit: false }, { keys: ['a'] }, { keys: ['enter', 'a'] }, { text: '', submit: false }, { keys: ['escape'] }]) {
            const { service, starts, written } = make()
            expect(await refusal(service.sendInput(LOST, input)), JSON.stringify(input)).toEqual({ status: 409, code: 'host_lost' })
            expect(starts).toEqual([])
            expect(written).toEqual([])
        }
    })

    test('a new shell that does not start is restart_failed', async () => {
        const { service } = make({ startSucceeds: false })
        expect(await refusal(service.sendInput(LOST, { keys: ['enter'] }))).toEqual({ status: 409, code: 'restart_failed' })
    })

    test('a shell the person ended stays exited: Enter in the view does not restart it, so neither does the API', async () => {
        const { service, starts, written } = make()
        expect(await refusal(service.sendInput(ENDED, { keys: ['enter'] }))).toEqual({ status: 409, code: 'exited' })
        expect(starts).toEqual([])
        expect(written).toEqual([])
    })

    test('Chat does not restart a host-lost shell', async () => {
        const { service, starts } = make()
        expect(await refusal(service.typeForChat(LOST, 'hello'))).toEqual({ status: 409, code: 'exited' })
        expect(starts).toEqual([])
    })

    test('MCP send_input carries restarted and list_sessions carries hostLost', async () => {
        const { service } = make()
        const mcp = async (name: string, args: Record<string, unknown>) => {
            const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
            const out = (await handleMcpBody(service, body, 't492', 't492', new AbortController().signal)) as {
                result?: { isError?: boolean; content?: Array<{ text: string }> }
            }
            return { isError: out?.result?.isError === true, text: out?.result?.content?.[0]?.text ?? '' }
        }
        const listed = await mcp('list_sessions', { scope: 'all' })
        expect(listed.isError).toBe(false)
        expect(listed.text).toContain('"hostLost": true')
        const refused = await mcp('send_input', { session_id: LOST, text: 'ls' })
        expect(refused.isError).toBe(true)
        expect(refused.text).toContain('host_lost')
        const sent = await mcp('send_input', { session_id: LOST, keys: ['enter'] })
        expect(sent.isError, sent.text).toBe(false)
        expect(JSON.parse(sent.text).session.restarted).toBe(true)
        const { service: other } = make()
        const outOther = (await handleMcpBody(other, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'send_input', arguments: { session_id: LOST, keys: ['enter'], wait_seconds: 1 } } }), 't492', 't492', new AbortController().signal)) as {
            result?: { isError?: boolean; content?: Array<{ text: string }> }
        }
        expect(outOther?.result?.content?.[0]?.text ?? '', 'wait_seconds keeps the restart visible').toMatch(/^restarted: /)
    })
})
