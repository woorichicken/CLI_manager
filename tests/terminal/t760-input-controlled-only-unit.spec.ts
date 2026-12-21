import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import type { Workspace } from '../../src/shared/types'

const original = { client: 'lead', since: 1234 }
const disconnected = { status: 409, code: 'disconnected' }

function fixture(releaseAt?: 'flush' | 'afterFirstWrite') {
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'ws', name: 'test', sessions: [{ id: 'lead', aiControl: { ...original } }] }]
    }
    const store = {
        get: (key: string) => structuredClone(data[key]),
        set: (key: string, value: unknown) => { data[key] = value }
    }
    const mark = () => (data.workspaces as Workspace[])[0].sessions[0].aiControl
    const attached: string[] = []
    const writes: string[] = []
    const controlledAtWrite: boolean[] = []
    let ptyChecks = 0
    const service = new ControlApiService({
        store,
        terminals: {
            events: new EventEmitter(),
            hasTerminal() {
                ptyChecks++
                return true
            },
            writeInput(_id: string, value: string) {
                controlledAtWrite.push(!!mark())
                writes.push(value)
                if (releaseAt === 'afterFirstWrite' && writes.length === 1) queueMicrotask(release)
                return true
            }
        },
        mirror: {
            attach: (id: string) => attached.push(id),
            flush() { if (releaseAt === 'flush') release() },
            inputBox: () => null,
            hasExited: () => false,
            lastOutputAt: () => 0,
            showsBusy: () => false,
            showsIdleInputBox: () => false,
            showsAwaitingInput: () => false,
            isPartial: () => false
        },
        hookStatus: () => null,
        broadcast() {}
    } as unknown as ControlApiDeps)
    const release = () => service.releaseSession('lead')
    const server = new ControlApiServer({ service, store, appVersion: 't760' })
    const route = server['routes'].find(r => r.method === 'POST' && r.pattern.test('/v1/sessions/lead/input'))!
    const post = async (body: Record<string, unknown>) => route.handler({
        params: { id: 'lead' }, query: new URLSearchParams(), body,
        client: 'watcher', signal: new AbortController().signal
    })
    return { post, release, mark, attached, writes, controlledAtWrite, ptyChecks: () => ptyChecks }
}

test('T760 controlledOnly input never reconnects or types into a released session', async () => {
    const f = fixture()
    f.release()
    expect(f.mark()).toBeUndefined()
    const result = await f.post({ text: 'resume', controlledOnly: true }).catch(error => error)
    expect({ mark: f.mark(), attached: f.attached, writes: f.writes }).toEqual({ mark: undefined, attached: [], writes: [] })
    expect(result).toMatchObject(disconnected)
    expect(f.ptyChecks()).toBe(0)
})

test('T760 release during the mirror flush stops the text before it is written', async () => {
    const f = fixture('flush')
    await expect(f.post({ text: 'draft', submit: false, controlledOnly: true })).rejects.toMatchObject(disconnected)
    expect(f.mark()).toBeUndefined()
    expect(f.writes).toEqual([])
    expect(f.attached).toEqual([])
})

for (const body of [{ keys: ['enter'] }, { text: '' }, { text: 'forced', force: true, submit: false }]) {
    test(`T760 controlledOnly checks both receipt and queued input for ${JSON.stringify(body)}`, async () => {
        const f = fixture()
        const pending = f.post({ ...body, controlledOnly: true })
        f.release()
        await expect(pending).rejects.toMatchObject(disconnected)
        await expect(f.post({ ...body, controlledOnly: true })).rejects.toMatchObject(disconnected)
        expect(f.mark()).toBeUndefined()
        expect(f.writes).toEqual([])
        expect(f.attached).toEqual([])
    })
}

test('T760 controlledOnly preserves the existing mark for text and keys', async () => {
    const f = fixture()
    await expect(f.post({ text: 'draft', submit: false, controlledOnly: true })).resolves.toMatchObject({ controlledBy: original.client })
    await f.post({ keys: ['enter'], controlledOnly: true })
    expect(f.mark()).toEqual(original)
    expect(f.attached).toEqual([])
    expect(f.writes).toEqual(['draft', '\r'])
})

test('T760 release between explicit keys stops the next key', async () => {
    const f = fixture('afterFirstWrite')
    await expect(f.post({ keys: ['a', 'enter'], controlledOnly: true })).rejects.toMatchObject(disconnected)
    expect(f.writes).toEqual(['a'])
    expect(f.mark()).toBeUndefined()
    expect(f.attached).toEqual([])
})

test('T760 controlledOnly accepts only literal true when present', async () => {
    const f = fixture()
    f.release()
    for (const controlledOnly of ['1', 1, false, 'true', null, [], {}]) {
        await expect(f.post({ text: 'draft', submit: false, controlledOnly })).rejects.toMatchObject({ status: 400, code: 'bad_request' })
    }
    expect(f.mark()).toBeUndefined()
    expect(f.attached).toEqual([])
    expect(f.writes).toEqual([])
})

test('T760 omitting controlledOnly still reconnects for text and keys', async () => {
    const f = fixture()
    f.release()
    await f.post({ text: 'draft', submit: false })
    expect(f.mark()?.client).toBe('watcher')
    f.release()
    await f.post({ keys: ['enter'] })
    expect(f.mark()?.client).toBe('watcher')
    expect(f.attached).toEqual(['lead', 'lead'])
    expect(f.writes).toEqual(['draft', '\r'])
})

test('T760 release after text leaves the existing automatic Enter behavior unchanged', async () => {
    const f = fixture('afterFirstWrite')
    await expect(f.post({ text: 'resume', controlledOnly: true })).resolves.toMatchObject({ aiControlled: false })
    expect(f.mark()).toBeUndefined()
    expect(f.controlledAtWrite).toEqual([true, false])
    expect(f.writes).toEqual(['resume', '\r'])
})
