import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import type { ConversationSnapshot } from '../../src/shared/conversation'
import type { Workspace } from '../../src/shared/types'

const original = { client: 'lead', since: 1234 }

function fixture() {
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'ws', name: 'test', sessions: [{ id: 'lead', aiControl: { ...original } }] }]
    }
    const store = {
        get: (key: string) => structuredClone(data[key]),
        set: (key: string, value: unknown) => { data[key] = value }
    }
    const mark = () => (data.workspaces as Workspace[])[0].sessions[0].aiControl
    const limits: number[] = []
    const attached: string[] = []
    const service = new ControlApiService({
        store,
        terminals: { events: new EventEmitter(), hasTerminal: () => false },
        mirror: {
            attach: (id: string) => attached.push(id),
            hasExited: () => false, showsAwaitingInput: () => false, isPartial: () => false
        },
        hookStatus: () => null,
        broadcast() {},
        async conversationSnapshot(sessionId: string, limit: number): Promise<ConversationSnapshot> {
            limits.push(limit)
            return {
                sessionId, agent: 'claude', turns: [], totalTurns: 0, truncated: false,
                working: false, prompt: null, queued: [], meta: null, revision: 1
            }
        }
    } as unknown as ControlApiDeps)
    // Run the GET handler in memory so release can occur exactly at the snapshot await.
    const server = new ControlApiServer({ service, store, appVersion: 't759' })
    const route = server['routes'].find(r => r.method === 'GET' && r.pattern.test('/v1/sessions/lead/turns'))!
    const get = async (query: string) => route.handler({
        params: { id: 'lead' }, query: new URLSearchParams(query), body: {},
        client: 'watcher', forwarded: false, signal: new AbortController().signal
    })
    return { get, mark, limits, attached, release: () => service.releaseSession('lead') }
}

test('T759 controlledOnly turns never reconnect a released session or read its transcript', async () => {
    const f = fixture()
    f.release()
    expect(f.mark()).toBeUndefined()
    const result = await f.get('limit=1&controlledOnly=1').catch(error => error)
    expect(f.mark()).toBeUndefined()
    expect(result).toMatchObject({ status: 409, code: 'disconnected' })
    expect(f.limits).toEqual([])
    expect(f.attached).toEqual([])
})

test('T759 controlledOnly turns discard a snapshot if released while awaiting it', async () => {
    const f = fixture()
    const pending = f.get('limit=1&controlledOnly=1')
    expect(f.limits).toEqual([1])
    f.release()
    await expect(pending).rejects.toMatchObject({ status: 409, code: 'disconnected' })
    expect(f.mark()).toBeUndefined()
    expect(f.attached).toEqual([])
})

test('T759 controlledOnly turns discard a snapshot if released while awaiting it, also after another reader put the mark back', async () => {
    const f = fixture()
    const pending = f.get('limit=1&controlledOnly=1')
    f.release()
    await f.get('limit=2')
    expect(f.mark()?.client).toBe('watcher')
    await expect(pending).rejects.toMatchObject({ status: 409, code: 'disconnected' })
    await expect(f.get('limit=1&controlledOnly=1')).resolves.toMatchObject({ session: { controlledBy: 'watcher' } })
})

test('T759 controlledOnly turns preserve the existing mark and pass the limit', async () => {
    const f = fixture()
    await expect(f.get('limit=1&controlledOnly=1')).resolves.toMatchObject({
        session: { aiControlled: true, controlledBy: original.client }, turns: []
    })
    expect(f.limits).toEqual([1])
    expect(f.mark()).toEqual(original)
    expect(f.attached).toEqual([])
})

test('T759 only literal 1 is valid when controlledOnly is present', async () => {
    const f = fixture()
    f.release()
    for (const value of ['', '0', 'true', '01']) {
        await expect(f.get('controlledOnly=' + value)).rejects.toMatchObject({ status: 400, code: 'bad_request' })
    }
    expect(f.mark()).toBeUndefined()
    expect(f.limits).toEqual([])
})

test('T759 turns without controlledOnly still reconnect a released session', async () => {
    const f = fixture()
    f.release()
    await expect(f.get('limit=1')).resolves.toMatchObject({ session: { aiControlled: true, controlledBy: 'watcher' } })
    expect(f.mark()?.client).toBe('watcher')
    expect(f.attached).toEqual(['lead'])
})
