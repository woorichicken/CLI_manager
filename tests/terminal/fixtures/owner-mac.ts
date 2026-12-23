import { expect } from '@playwright/test'
import { EventEmitter } from 'events'
import path from 'path'
import { DEFAULT_CONTROL_API } from '../../../src/shared/types'
import { ChecklistStore } from '../../../src/main/ChecklistStore'
import { ControlApiServer } from '../../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../../src/main/ControlApiService'
import { CronService } from '../../../src/main/CronService'
import { CronStore } from '../../../src/main/CronStore'
import type { Sandbox } from './fake-ssh-host'

/** The Mac that owns jobs and checklists: a real ControlApiServer over real stores, found through the fake ssh's home. */
export interface Owner {
    crons: CronStore
    checklists: ChecklistStore
    runs: string[]
    stop: () => Promise<void>
}

export function memory(data: Record<string, unknown> = {}): { get: (key: string) => unknown; set: (key: string, value: unknown) => void } {
    return { get: (key) => structuredClone(data[key]), set: (key, value) => void (data[key] = structuredClone(value)) }
}

export async function owner(box: Sandbox, more: Partial<ControlApiDeps> = {}, cronMore: Record<string, unknown> = {}, hooks: { beforeOpen?: () => Promise<unknown> } = {}): Promise<Owner> {
    const store = memory()
    const checklists = new ChecklistStore(store)
    const crons = new CronStore(store)
    const runs: string[] = []
    const cronService = new CronService({
        store: crons,
        openSession: async (input: { name?: string }) => {
            runs.push(input.name ?? '')
            await hooks.beforeOpen?.()
            return { sessionId: 'opened-1', terminalStarted: true, promptSent: true }
        },
        loops: () => ({ projects: [], sessions: [] }), typeIntoLoop: async () => 'submitted', apiOn: () => true, hasTerminal: () => false,
        attachedPty: () => 'pty', loopRefusal: async () => null, ensureMainWindow: async () => undefined, notify: () => undefined, focusSession: () => true, ...cronMore
    } as never)
    const quiet = new Proxy({}, { get: () => () => false })
    const service = new ControlApiService({
        store, terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false, isAlive: () => false }), mirror: quiet, broadcast: () => undefined,
        hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists, remoteHosts: () => [], ...more
    } as unknown as ControlApiDeps)
    const server = new ControlApiServer({ service, crons: cronService, store, appVersion: 't881', homeDir: path.join(box.home, '.climanager') })
    const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    expect(state.running, state.error).toBe(true)
    return { crons, checklists, runs, stop: () => server.stop() }
}
