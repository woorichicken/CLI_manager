import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import type { Workspace } from '../../src/shared/types'

const original = { client: 'lead', since: 1234 }
const disconnected = { status: 409, code: 'disconnected' }
const stopped = (written: boolean) => ({ ...disconnected, details: { written } })

interface FixtureOptions {
    agent?: 'claude' | 'opencode'
    /** The typed text stays in the input box until this many Enters arrived. */
    entersToSubmit?: number
    /** Another caller's plain read puts the AI mark back right after the release. */
    reattach?: boolean
    /** Instead of a release, the session goes: closed over the API, or removed in the window. */
    goneBy?: 'close' | 'remove'
    /** A session without the AI mark is opened under the same id right after. */
    reopened?: boolean
}

function fixture(releaseAt?: 'flush' | 'afterFirstWrite' | 'afterFirstEnter', { agent, entersToSubmit, reattach, goneBy, reopened }: FixtureOptions = {}) {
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
    let opened = 'first'
    const reached: string[] = []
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
                reached.push(opened)
                if (releaseAt === 'afterFirstWrite' && writes.length === 1) queueMicrotask(handBack)
                if (releaseAt === 'afterFirstEnter' && value === '\r' && enters() === 1) queueMicrotask(handBack)
                return true
            },
            killTerminal() {},
            forgetSession() {}
        },
        relations: { forget() {} },
        mirror: {
            attach: (id: string) => attached.push(id),
            detach() {},
            flush() { if (releaseAt === 'flush') release() },
            inputBox: box, bracketedPaste: () => false,
            opencodeInput: box,
            hasExited: () => false,
            lastOutputAt: () => 0, lastScreenChangeAt: () => 0,
            showsBusy: () => false,
            showsIdleInputBox: () => false,
            showsAwaitingInput: () => false,
            isPartial: () => false
        },
        conversationSnapshot: async () => ({ agent: 'claude', turns: [], totalTurns: 0, truncated: false, working: false }),
        hookStatus: () => null,
        broadcast() {}
    } as unknown as ControlApiDeps)
    const release = () => service.releaseSession('lead')
    const leave = () => {
        if (goneBy === 'close') service.closeSession('lead')
        else service.forgetSession('lead')
        const [workspace] = structuredClone(data.workspaces) as Workspace[]
        workspace.sessions = reopened ? [{ id: 'lead', cliToolName: agent } as Workspace['sessions'][number]] : []
        data.workspaces = [workspace]
        opened = 'second'
    }
    const handBack = () => {
        if (goneBy) return leave()
        release()
        if (reattach) void service.readTurns('lead', { client: 'reader' })
    }
    const server = new ControlApiServer({ service, store, appVersion: 't760' })
    const route = server['routes'].find(r => r.method === 'POST' && r.pattern.test('/v1/sessions/lead/input'))!
    const post = async (body: Record<string, unknown>) => route.handler({
        params: { id: 'lead' }, query: new URLSearchParams(), body,
        client: 'watcher', forwarded: false, signal: new AbortController().signal
    })
    return { post, release, leave, reached, mark, attached, writes, controlledAtWrite, ptyChecks: () => ptyChecks }
}

test('T760 controlledOnly input never reconnects or types into a released session', async () => {
    const f = fixture()
    f.release()
    expect(f.mark()).toBeUndefined()
    const result = await f.post({ text: 'resume', controlledOnly: true }).catch(error => error)
    expect({ mark: f.mark(), attached: f.attached, writes: f.writes }).toEqual({ mark: undefined, attached: [], writes: [] })
    expect(result).toMatchObject(stopped(false))
    expect(f.ptyChecks()).toBe(0)
})

test('T760 release during the mirror flush stops the text before it is written', async () => {
    const f = fixture('flush')
    await expect(f.post({ text: 'draft', submit: false, controlledOnly: true })).rejects.toMatchObject(stopped(false))
    expect(f.mark()).toBeUndefined()
    expect(f.writes).toEqual([])
    expect(f.attached).toEqual([])
})

for (const body of [{ keys: ['enter'] }, { text: '' }, { text: 'forced', force: true, submit: false }]) {
    test(`T760 controlledOnly checks both receipt and queued input for ${JSON.stringify(body)}`, async () => {
        const f = fixture()
        const pending = f.post({ ...body, controlledOnly: true })
        f.release()
        await expect(pending).rejects.toMatchObject(stopped(false))
        await expect(f.post({ ...body, controlledOnly: true })).rejects.toMatchObject(stopped(false))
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
    await expect(f.post({ keys: ['a', 'enter'], controlledOnly: true })).rejects.toMatchObject(stopped(true))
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
    expect(result).toMatchObject(stopped(true))
    expect(f.mark()).toBeUndefined()
    expect(f.attached).toEqual([])
})

test('T760 release after the text also stops the keys that follow it', async () => {
    const f = fixture('afterFirstWrite')
    const result = await f.post({ text: 'draft', submit: false, keys: ['enter'], controlledOnly: true }).catch(error => error)
    expect(f.writes).toEqual(['draft'])
    expect(result).toMatchObject(stopped(true))
})

for (const agent of ['claude', 'opencode'] as const) {
    test(`T760 release after the first Enter stops the ${agent} Enter retry`, async () => {
        const f = fixture('afterFirstEnter', { agent, entersToSubmit: 2 })
        const result = await f.post({ text: 'resume', controlledOnly: true }).catch(error => error)
        expect({ writes: f.writes, controlledAtWrite: f.controlledAtWrite }).toEqual({ writes: ['resume', '\r'], controlledAtWrite: [true, true] })
        expect(result).toMatchObject(stopped(true))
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

for (const [releaseAt, agent, writes] of [
    ['afterFirstWrite', 'claude', ['resume']],
    ['afterFirstEnter', 'claude', ['resume', '\r']],
    ['afterFirstEnter', 'opencode', ['resume', '\r']]
] as const) {
    test(`T760 a mark put back by another read does not revive the ${agent} input stopped ${releaseAt}`, async () => {
        const f = fixture(releaseAt, { agent, entersToSubmit: 2, reattach: true })
        const result = await f.post({ text: 'resume', controlledOnly: true }).catch(error => error)
        expect(f.writes).toEqual(writes)
        expect(result).toMatchObject(stopped(true))
        expect(f.mark()?.client).toBe('reader')
    })
}

test('T760 a release stops the input being typed and the one waiting behind it, with or without the option', async () => {
    for (const first of [{ controlledOnly: true }, {}]) {
        const f = fixture('afterFirstWrite')
        const results = await Promise.all([
            f.post({ text: 'echo A', ...first }).catch(error => error),
            f.post({ text: 'echo B' }).catch(error => error)
        ])
        expect(f.writes).toEqual(['echo A'])
        expect(results).toMatchObject([stopped(true), stopped(false)])
        expect(f.mark()).toBeUndefined()
    }
})

test('T760 an input received after the release is typed, behind whatever the stopped one left', async () => {
    const f = fixture('afterFirstWrite')
    await expect(f.post({ text: 'echo A', controlledOnly: true })).rejects.toMatchObject(stopped(true))
    await expect(f.post({ text: 'echo B' })).resolves.toMatchObject({ controlledBy: 'watcher' })
    expect(f.writes).toEqual(['echo A', 'echo B', '\r'])
})

test('T760 without a release two inputs keep their order and the lost Enter is pressed again without the option', async () => {
    const queued = fixture()
    await Promise.all([queued.post({ text: 'echo A', controlledOnly: true }), queued.post({ text: 'echo B' })])
    expect(queued.writes).toEqual(['echo A', '\r', 'echo B', '\r'])
    const retried = fixture(undefined, { agent: 'claude', entersToSubmit: 2 })
    await retried.post({ text: 'resume' })
    expect(retried.writes).toEqual(['resume', '\r', '\r'])
})

for (const goneBy of ['close', 'remove'] as const) {
    test(`T760 input to a session gone by ${goneBy} never reaches the next one with its id`, async () => {
        for (const option of [{ controlledOnly: true }, {}]) {
            const waiting = fixture(undefined, { goneBy, reopened: true })
            const pending = waiting.post({ text: 'echo A', ...option }).catch(error => error)
            waiting.leave()
            expect(await pending).toMatchObject(stopped(false))
            expect(waiting.writes).toEqual([])
            await waiting.post({ text: 'fresh' })
            expect(waiting.reached).toEqual(['second', 'second'])

            const keys = fixture('afterFirstWrite', { goneBy, reopened: true })
            expect(await keys.post({ keys: ['a', 'enter'], ...option }).catch(error => error)).toMatchObject(stopped(true))
            expect([keys.writes, keys.reached]).toEqual([['a'], ['first']])
        }
    })

    for (const agent of ['claude', 'opencode'] as const) {
        test(`T760 no Enter follows into the next session with the id after ${goneBy} (${agent})`, async () => {
            const [typed, entered] = [fixture('afterFirstWrite', { goneBy, reopened: true, agent, entersToSubmit: 2 }),
                fixture('afterFirstEnter', { goneBy, reopened: true, agent, entersToSubmit: 2 })]
            const results = await Promise.all([typed, entered].map(f => f.post({ text: 'resume', controlledOnly: true }).catch(error => error)))
            expect(results).toMatchObject([stopped(true), stopped(true)])
            expect([typed.writes, typed.reached]).toEqual([['resume'], ['first']])
            expect([entered.writes, entered.reached]).toEqual([['resume', '\r'], ['first', 'first']])
        })
    }

    test(`T760 a session gone by ${goneBy} with none after it answers not_found`, async () => {
        const f = fixture('afterFirstWrite', { goneBy })
        await expect(f.post({ keys: ['a', 'enter'], controlledOnly: true })).rejects.toMatchObject({ status: 404, code: 'not_found' })
        expect(f.writes).toEqual(['a'])
    })
}
