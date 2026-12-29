import { expect, test } from '@playwright/test'
import { TerminalManager } from './fixtures/terminal-manager'
import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'

test('T2022 a session keeps its creation time and first terminal start across exit and reload', async () => {
    const data: Record<string, unknown> = { workspaces: [{ id: 'ws', path: '/work', name: 'Work', sessions: [{ id: 'legacy' }] }] }
    const events = new EventEmitter()
    const quiet = new Proxy({}, { get: () => () => false })
    const service = () => new ControlApiService({
        store: { get: (key: string) => structuredClone(data[key]), set: (key: string, v: unknown) => { data[key] = structuredClone(v) } },
        terminals: { events, hasTerminal: () => false, awaitsNewShell: () => false },
        hookStatus: () => null, mirror: quiet, relations: quiet, broadcast() {}
    } as unknown as ControlApiDeps)
    const api = service()
    api['waitForPty'] = async () => false
    const before = Date.now()
    const { session } = await api.openSession({ workspaceId: 'ws', client: 'test' })
    expect(session.terminalStarted).toBe(false)
    expect(Date.parse(session.createdAt!)).toBeGreaterThanOrEqual(before)
    expect(Date.parse(session.createdAt!)).toBeLessThanOrEqual(Date.now())
    events.emit('created', session.id, 80, 24)
    events.emit('exited', session.id, { by: 'program' })
    const reloaded = service()
    expect(reloaded.listSessions().find(s => s.id === session.id)).toMatchObject({ createdAt: session.createdAt, terminalStarted: true })
    expect(reloaded.getSession('legacy')).toMatchObject({ createdAt: null, terminalStarted: null })
})

for (const guarded of [false, true]) test(`T2022 a failed start record leaves the ${guarded ? 'app' : 'daemon'} terminal connected`, () => {
    const terminals = new TerminalManager()
    const quiet = new Proxy({}, { get: () => () => false })
    let writes = 0
    new ControlApiService({
        store: {
            get: (key: string) => key === 'workspaces' ? [{ id: 'ws', sessions: [{ id: 's', terminalStarted: false }] }] : undefined,
            set: () => { writes++; throw new Error('ENOSPC') }
        },
        terminals, hookStatus: () => null, mirror: quiet, relations: quiet, broadcast() {}
    } as unknown as ControlApiDeps)
    const seen: string[] = []
    terminals.events.on('created', () => seen.push('created'))
    terminals.events.on('output', (_, text) => seen.push(text))
    terminals.events.on('exited', () => seen.push('exited'))
    const source = new EventEmitter()
    terminals['registerPty']('s', {
        pid: 123, onData: (cb: (text: string) => void) => source.on('data', cb),
        onExit: (cb: (exit: { exitCode: number }) => void) => source.on('exit', cb)
    }, 80, 24, guarded)
    source.emit('data', 'hello')
    source.emit('exit', { exitCode: 0 })
    expect(writes).toBe(1)
    expect(seen).toEqual(['created', 'hello', 'exited'])
})
