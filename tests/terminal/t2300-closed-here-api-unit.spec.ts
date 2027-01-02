import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { DEFAULT_CONTROL_API, type ClosedHereResult } from '../../src/shared/types'
import { memory } from './fixtures/owner-mac'

test('T2300 forwarded REST restores a listed full id, checks an optional Mac and reports Undo and duplicates', async ({}, info) => {
    const row = { id: 'aba8c1b0-0194-45d0-875c-757cf538aed7', name: 'Sketches', host: 'Cedar', mac: 'cedar-mac' }
    const { id, mac } = row
    const calls: string[] = []
    const store = memory()
    let result: ClosedHereResult = true
    const closedHere = {
        list: () => [{ ...row, memo: 'private' }],
        restore: async (target: string) => { calls.push(target); return result }
    }
    const service = new ControlApiService({ store, closedHere, terminals: { events: new EventEmitter() } } as unknown as ControlApiDeps)
    const server = new ControlApiServer({ service, store, homeDir: info.outputPath('api'), appVersion: 't2300' })
    try {
        const { url, token } = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
        const call = (body?: unknown, extra: Record<string, string> = {}) => fetch(url + '/v1/closed-here', {
            method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body),
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Climanager-Forwarded': '1', ...extra }
        })
        for (const body of [undefined, { id }]) expect((await call(body, { Authorization: '' })).status).toBe(401)
        expect((await call({ id }, { Origin: 'https://example.org' })).status).toBe(403)
        expect(await (await call()).json()).toEqual({ sessions: [row] })
        for (const body of [{}, { id, mac: '' }, { id, mac: 1 }, { id: 5 }, { id: '' }, { id, mac, focus: true }]) expect((await call(body)).status).toBe(400)
        for (const body of [{ id: id.slice(0, 8), mac }, { id: 'missing', mac }, { id, mac: 'other' }]) expect((await call(body)).status).toBe(404)
        expect(calls).toEqual([])
        for (const [answer, message] of [['duplicate', 'More than one Mac has this session id'], ['waiting', 'Undo'], ['unavailable', 'restore'], [false, 'restore']] as const) {
            result = answer
            const reply = await call({ id, mac })
            expect.soft(reply.status).toBe(409)
            expect.soft((await reply.json()).error?.message).toEqual(expect.stringContaining(message))
        }
        result = true
        for (const body of [{ id, mac }, { id }]) expect(await (await call(body)).json()).toEqual({ ok: true })
        expect([...new Set(calls)]).toEqual([id])
    } finally {
        await server.stop()
    }
})
