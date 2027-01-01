import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { EndedSessions } from '../../src/main/EndedSessions'
import { FINISHED_REQUESTS_KEY } from '../../src/main/FinishedSessions'

const noSpace = () => Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })

function disk() {
    const files = new Map<string, unknown>()
    const full = new Set<string>()
    return {
        full,
        get: (key: string) => structuredClone(files.get(key)),
        set: (key: string, value: unknown) => {
            if (full.has(key)) throw noSpace()
            files.set(key, structuredClone(value))
        }
    }
}

function sessions(store: ReturnType<typeof disk>, noteApiInput?: ControlApiDeps['noteApiInput'], noteSessionRead?: ControlApiDeps['noteSessionRead']) {
    store.set('workspaces', [{ id: 'ws', name: 'test', sessions: [{ id: 'worker', aiControl: { client: 'test', since: 1 } }] }])
    const writes: string[] = []
    const service = new ControlApiService({
        store,
        terminals: {
            events: new EventEmitter(),
            hasTerminal: () => true,
            writeInput: (_id: string, value: string) => { writes.push(value); return true },
            killTerminal() {},
            forgetSession() {}
        },
        relations: { forget() {} },
        mirror: {
            attach() {}, detach() {}, flush() {}, size: () => null, screen: () => ['worker screen'], inputBox: () => null, bracketedPaste: () => false,
            hasExited: () => false, lastOutputAt: () => 0, lastScreenChangeAt: () => 0,
            showsBusy: () => false, showsIdleInputBox: () => false, showsAwaitingInput: () => false, asksQuestion: () => false, isPartial: () => false
        },
        hookStatus: () => null,
        noteApiInput,
        noteSessionRead,
        broadcast() {}
    } as unknown as ControlApiDeps)
    return { service, writes }
}

test('T2063 words sent just before their session is ended stay on record when Undo brings it back', async () => {
    const store = disk()
    const noted: string[] = []
    const { service, writes } = sessions(store, (_id, text, origin) => noted.push(`${origin.caller}: ${text}`))
    const ended = new EndedSessions({
        store, enabled: () => true, close: (id) => service.closeSession(id), setRelationsAside() {}, bringRelationsBack() {},
        writeMemo() {}, restored() {}, changed() {}, waitMs: 60_000
    })
    const sending = service.sendInput('worker', { text: 'check the report', client: 'test', caller: 'lead' }).catch(() => undefined)
    await expect.poll(() => writes).toEqual(['check the report', '\r'])
    expect(ended.end('ws', 'worker')).toBe(true)
    await sending
    expect(ended.undo('worker')).toBeTruthy()
    expect(noted).toEqual(['lead: check the report'])
})

test('T2063 submitted input stays successful when its follow-up cannot be saved', async () => {
    const store = disk()
    const { service, writes } = sessions(store, (_id, text) => store.set(FINISHED_REQUESTS_KEY, text))
    store.full.add(FINISHED_REQUESTS_KEY)
    const input = { text: 'check the report', client: 'test' }
    const sent = await service.sendInput('worker', input)
    expect(sent.submitted).not.toBe(false)
    expect(sent.note).toMatch(/submitted.*do not resend/i)
    expect(writes).toEqual([input.text, '\r'])
    expect(store.get(FINISHED_REQUESTS_KEY)).toBeUndefined()
    store.full.clear()
    const next = await service.sendInput('worker', { ...input, text: 'next report' })
    expect(next.note).toBeUndefined()
    expect(store.get(FINISHED_REQUESTS_KEY)).toBe('next report')
    store.set('workspaces', [{ id: 'ws', name: 'test', sessions: [{ id: 'worker' }] }])
    store.full.add('workspaces')
    await expect(service.sendInput('worker', { ...input, client: 'another' })).rejects.toThrow('ENOSPC')
    expect(writes).toEqual([input.text, '\r', 'next report', '\r'])
})

test('T2063 sending and waiting returns the submitted input and the screen despite failed bookkeeping', async () => {
    const store = disk()
    const record = () => { throw noSpace() }
    const { service, writes } = sessions(store, record, record)
    const input = { text: 'wait for the report', client: 'test', caller: 'lead' }
    const result = await service.sendInputAndWait('worker', input, 0, new AbortController().signal)
    expect(result.submitted).not.toBe(false)
    expect(result.note).toMatch(/submitted.*do not resend/i)
    expect(result.output.lines).toEqual(['worker screen'])
    expect(writes).toEqual([input.text, '\r'])
})

test('T2063 an input whose agent was not confirmed says so too when its follow-up cannot be saved', async () => {
    const { service } = sessions(disk(), () => { throw noSpace() })
    Object.assign(service, { typeAndSubmit: async (_id: string, input: { onUnaskable?: () => void }) => { input.onUnaskable?.(); return true } })
    const sent = await service.sendInput('worker', { text: 'check the report', client: 'test' })
    expect(sent.agentConfirmed).toBe(false)
    expect(sent.note).toMatch(/without knowing that an agent is in front.*do not resend/i)
})

test('T2063 the first words to a bot are not said to have failed when only their record did', async () => {
    const store = disk()
    const { service, writes } = sessions(store)
    store.set('workspaces', [{ id: 'ws', name: 'test', sessions: [{ id: 'worker', bot: 'scout', botPreamble: true, aiControl: { client: 'test', since: 1 } }] }])
    store.full.add('workspaces')
    expect(await service.typeForChat('worker', 'good morning', undefined, undefined, { botPreamble: true })).toBe(true)
    expect(writes.join('')).toMatch(/good morning\r$/)
})

test('T2063 a first prompt waiting behind a question does not go in twice when its record cannot be saved', async () => {
    const { service, writes } = sessions(disk(), () => { throw noSpace() })
    const starts = { landed: async () => true }
    Object.assign((service as unknown as { deps: object }).deps, { starts })
    const origin = { caller: 'lead', client: 'test' }
    const settle = Reflect.get(service, 'settleFirstPrompt') as (id: string, given: { outcome: string; at: number }, prompt: string, from: typeof origin) => { sent: boolean; pending: boolean; note?: string }
    const first = settle.call(service, 'worker', { outcome: 'question', at: Date.now() }, 'check the report', origin)
    expect(first).toMatchObject({ sent: false, pending: true })
    expect(first.note).not.toMatch(/submitted/i)
    await service.sendInput('worker', { text: 'check the report', ...origin })
    expect(writes).toEqual([])
})
