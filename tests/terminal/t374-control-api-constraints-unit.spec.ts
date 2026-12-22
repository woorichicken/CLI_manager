import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { CronStore } from '../../src/main/CronStore'
import { CronService, CRON_MADE_IN_WINDOW } from '../../src/main/CronService'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import type { ControlApiService } from '../../src/main/ControlApiService'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'

function fakeStore() {
    const data: Record<string, unknown> = {}
    return { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
}

const stand = { clearOrchestrators: () => {}, noteCaller: () => {} } as unknown as ControlApiService

function cronService(): CronService {
    return new CronService({
        store: new CronStore(fakeStore()),
        openSession: async () => ({ sessionId: 'api-s1', terminalStarted: true, promptSent: true }),
        loops: () => ({ projects: [], sessions: [] }),
        typeIntoLoop: async () => 'submitted',
        apiOn: () => true,
        hasTerminal: () => false,
        attachedPty: () => 'pty',
        loopRefusal: async () => null,
        ensureMainWindow: async () => {},
        notify: () => {},
        focusSession: () => true
    })
}

async function withEnv<T>(patch: Record<string, string | undefined>, body: () => Promise<T>): Promise<T> {
    const saved: Record<string, string | undefined> = {}
    for (const key of Object.keys(patch)) {
        saved[key] = process.env[key]
        if (patch[key] === undefined) delete process.env[key]
        else process.env[key] = patch[key]
    }
    try {
        return await body()
    } finally {
        for (const key of Object.keys(saved)) {
            if (saved[key] === undefined) delete process.env[key]
            else process.env[key] = saved[key]
        }
    }
}

test.describe('T374 Control API constraints the deleted comments stated', () => {
    test('a discovery file left from before with a wider mode is set back to 0600 on start', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t374-'))
        const file = path.join(home, 'control-api.json')
        fs.writeFileSync(file, '{"url":"http://127.0.0.1:1","token":"old","pid":1}\n', { mode: 0o644 })
        fs.chmodSync(file, 0o644)
        const server = new ControlApiServer({ service: stand, store: fakeStore(), appVersion: 't374', homeDir: home })
        try {
            const state = await withEnv({ CLIMANAGER_HOME: home }, () => server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 }))
            expect(state.running, state.error).toBe(true)
            expect(fs.statSync(file).mode & 0o777).toBe(0o600)
            expect(JSON.parse(fs.readFileSync(file, 'utf8')).token).toBe(state.token)
        } finally {
            await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
            fs.rmSync(home, { recursive: true, force: true })
        }
    })

    test('a client naming itself "app" on POST /v1/crons is stored as api, not as a job made in the window', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t374-'))
        const server = new ControlApiServer({ service: stand, crons: cronService(), store: fakeStore(), appVersion: 't374', homeDir: home })
        try {
            const state = await withEnv({ CLIMANAGER_HOME: home }, () => server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 }))
            expect(state.running, state.error).toBe(true)
            const made = await fetch(state.url + '/v1/crons', {
                method: 'POST',
                headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json', 'X-Client-Name': CRON_MADE_IN_WINDOW },
                body: JSON.stringify({ name: 'spoof', schedule: '0 8 * * 1-5', agent: 'claude', cwd: home, prompt: 'hi' })
            })
            expect(made.status).toBe(201)
            const cron = (await made.json()).cron
            expect(cron.createdBy).toBe('api')
            expect(cron.createdBy).not.toBe(CRON_MADE_IN_WINDOW)
        } finally {
            await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
            fs.rmSync(home, { recursive: true, force: true })
        }
    })

    test('test mode without CLIMANAGER_HOME refuses to start and writes no discovery file; with it, starts', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t374-'))
        const server = new ControlApiServer({ service: stand, store: fakeStore(), appVersion: 't374', homeDir: home })
        try {
            const refused = await withEnv({ CLIMANGER_TEST_USERDATA: home, CLIMANAGER_HOME: undefined }, () =>
                server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 }))
            expect(refused.running).toBe(false)
            expect(refused.error).toBe('Disabled in test mode without CLIMANAGER_HOME')
            expect(fs.existsSync(path.join(home, 'control-api.json'))).toBe(false)

            const started = await withEnv({ CLIMANGER_TEST_USERDATA: home, CLIMANAGER_HOME: home }, () =>
                server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 }))
            expect(started.running, started.error).toBe(true)
        } finally {
            await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
            fs.rmSync(home, { recursive: true, force: true })
        }
    })
})
