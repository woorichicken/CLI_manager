import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import type { Workspace } from '../../src/shared/types'

const original = { client: 'lead', since: 1234 }
const disconnected = { status: 409, code: 'disconnected' }

interface FixtureOptions {
    agent?: 'claude' | 'opencode'
    /** The typed text stays in the input box until this many Enters arrived. */
    entersToSubmit?: number
}

function fixture(releaseAt?: 'flush' | 'afterFirstWrite' | 'afterFirstEnter', { agent, entersToSubmit }: FixtureOptions = {}) {
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'ws', name: 'test', sessions: [{ id: 'lead', cliToolName: agent, aiControl: { ...original } }] }]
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
    const enters = () => writes.filter(value => value === '\r').length
    const box = () => {
        if (entersToSubmit === undefined) return null
        return { typed: enters() < entersToSubmit ? writes.filter(value => value !== '\r').join('') : '' }
    }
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
                if (releaseAt === 'afterFirstEnter' && value === '\r' && enters() === 1) queueMicrotask(release)
                return true
            }
        },
        mirror: {
            attach: (id: string) => attached.push(id),
            flush() { if (releaseAt === 'flush') release() },
            inputBox: box,
            opencodeInput: box,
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
        client: 'watcher', forwarded: false, signal: new AbortController().signal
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

test('T760 release after the text stops the automatic Enter', async () => {
    const f = fixture('afterFirstWrite')
    const result = await f.post({ text: 'resume', controlledOnly: true }).catch(error => error)
    expect({ writes: f.writes, controlledAtWrite: f.controlledAtWrite }).toEqual({ writes: ['resume'], controlledAtWrite: [true] })
    expect(result).toMatchObject(disconnected)
    expect(f.mark()).toBeUndefined()
    expect(f.attached).toEqual([])
})

test('T760 release after the text also stops the keys that follow it', async () => {
    const f = fixture('afterFirstWrite')
    const result = await f.post({ text: 'draft', submit: false, keys: ['enter'], controlledOnly: true }).catch(error => error)
    expect(f.writes).toEqual(['draft'])
    expect(result).toMatchObject(disconnected)
})

for (const agent of ['claude', 'opencode'] as const) {
    test(`T760 release after the first Enter stops the ${agent} Enter retry`, async () => {
        const f = fixture('afterFirstEnter', { agent, entersToSubmit: 2 })
        const result = await f.post({ text: 'resume', controlledOnly: true }).catch(error => error)
        expect({ writes: f.writes, controlledAtWrite: f.controlledAtWrite }).toEqual({ writes: ['resume', '\r'], controlledAtWrite: [true, true] })
        expect(result).toMatchObject(disconnected)
        expect(f.mark()).toBeUndefined()
        expect(f.attached).toEqual([])
    })

    test(`T760 a session still controlled keeps the ${agent} Enter retry`, async () => {
        const f = fixture(undefined, { agent, entersToSubmit: 2 })
        const result = await f.post({ text: 'resume', controlledOnly: true })
        expect(result).toMatchObject({ aiControlled: true })
        expect(result).not.toHaveProperty('submitted')
        expect(f.writes).toEqual(['resume', '\r', '\r'])
    })
}

test('T760 release after a taken Enter is still a success', async () => {
    const f = fixture('afterFirstEnter', { agent: 'claude', entersToSubmit: 1 })
    await expect(f.post({ text: 'resume', controlledOnly: true })).resolves.toMatchObject({ aiControlled: false })
    expect(f.writes).toEqual(['resume', '\r'])
})

test('T760 without controlledOnly a release leaves the automatic Enter and its retry unchanged', async () => {
    const f = fixture('afterFirstWrite', { agent: 'claude', entersToSubmit: 2 })
    await expect(f.post({ text: 'resume' })).resolves.toMatchObject({ aiControlled: false })
    expect(f.writes).toEqual(['resume', '\r', '\r'])
    expect(f.controlledAtWrite).toEqual([true, false, false])
})
