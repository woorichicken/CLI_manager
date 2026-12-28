import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { ApiInputLog, inputHash, type ApiInputEntry } from '../../src/main/ApiInputLog'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'

function setup() {
    const log = new ApiInputLog(null)
    const host = { id: 'other', target: 'peer', enabled: true, runsCliManager: true, name: 'Peer' }
    const calls: { method: string; path: string; body: Buffer }[] = []
    const sessions = [{ id: 'here' }, { id: 'there', remote: { host: 'peer', via: 'daemon' } }]
    const service = new ControlApiService({
        terminals: { events: new EventEmitter() },
        store: { get: () => [{ id: 'w', sessions }] },
        remoteHosts: () => [host],
        macRunning: (remote?: { host: string }) => remote ? 'mac-peer' : 'mac-self',
        receiveApiInput: (id: string, entry: ApiInputEntry) => log.receive(id, entry),
        remoteApi: async (_destination: string, _name: string, request: (typeof calls)[number]) => {
            calls.push(request)
            throw new Error('offline')
        }
    } as unknown as ControlApiDeps)
    return { service, host, calls, log }
}

const entry = { h: inputHash('Test message'), client: 'finished', at: Date.now() }

test('T1912 only forwarded app receipts from a listed Mac can mark a session running here', () => {
    const { service, host, log } = setup()
    const body = { macId: 'mac-peer', entry }
    const receive = (data: object, id = 'here', client = 'host-sessions@Book', forwarded = true) =>
        service.receiveApiInput(id, { ...data }, client, forwarded)
    expect(() => receive(body, 'here', 'host-sessions@Book', false)).toThrow()
    expect(() => receive(body, 'here', 'clim@Book')).toThrow()
    expect(() => receive({ ...body, macId: 'unknown' })).toThrow()
    expect(() => receive(body, 'there')).toThrow()
    expect(() => receive(body, 'gone')).toThrow()
    for (const invalid of [{ h: 'words' }, { client: {} }, { text: 'Test message' }, { at: -1 }, { fromName: 'a'.repeat(121) }]) {
        expect(() => receive({ ...body, entry: { ...entry, ...invalid } })).toThrow()
    }
    host.enabled = false
    expect(() => receive(body)).toThrow()
    expect(log.entries('here')).toEqual([])
    host.enabled = true
    receive(body)
    receive(body)
    expect(log.entries('here')).toEqual([entry])
})

test('T1912 no relay via general forwarding, offline and disabled hosts do not hold up typing', async () => {
    const { service, host, calls } = setup()
    const path = '/v1/sessions/there/api-inputs'
    await expect(service.forwardToHost('other', { method: 'POST', path, client: 'host-sessions' })).rejects.toMatchObject({ status: 403 })
    await service.shareApiInput('there', entry)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'POST', path })
    expect(JSON.parse(calls[0].body.toString())).toEqual({ macId: 'mac-self', entry })
    host.enabled = false
    await service.shareApiInput('there', entry)
    await service.shareApiInput('here', entry)
    expect(calls).toHaveLength(1)
})
