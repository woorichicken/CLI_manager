import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import type { ControlApiService } from '../../src/main/ControlApiService'
import { DEFAULT_CONTROL_API, type ControlApiSettings } from '../../src/shared/types'

function fakeStore() {
    const data: Record<string, unknown> = {}
    return { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
}

const stand = { clearOrchestrators: () => {}, noteCaller: () => {} } as unknown as ControlApiService

const effective = (saved: Partial<ControlApiSettings> | undefined): ControlApiSettings => ({ ...DEFAULT_CONTROL_API, ...(saved ?? {}) })

test.describe('T473 Control API is on by default', () => {
    test('nothing saved → on at the usual port; a saved choice still wins', () => {
        expect(DEFAULT_CONTROL_API.enabled).toBe(true)
        expect(effective(undefined)).toMatchObject({ enabled: true, port: 47821 })
        expect(effective({}).enabled).toBe(true)
        expect(effective({ enabled: false }).enabled).toBe(false)
        expect(effective({ port: 50000 })).toMatchObject({ enabled: true, port: 50000 })
    })

    test('a fresh app with no saved setting listens on 127.0.0.1 and answers /v1/health only with the token', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t473-'))
        const server = new ControlApiServer({ service: stand, store: fakeStore(), appVersion: 't473', homeDir: home })
        const previous = process.env.CLIMANAGER_HOME
        process.env.CLIMANAGER_HOME = home
        try {
            const state = await server.apply({ ...effective(undefined), port: 0 })
            expect(state.running, state.error).toBe(true)
            expect(state.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
            const withToken = await fetch(`${state.url}/v1/health`, { headers: { Authorization: `Bearer ${state.token}` } })
            expect(withToken.status).toBe(200)
            const without = await fetch(`${state.url}/v1/health`)
            expect(without.status).toBe(401)
        } finally {
            await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
            if (previous === undefined) delete process.env.CLIMANAGER_HOME
            else process.env.CLIMANAGER_HOME = previous
            fs.rmSync(home, { recursive: true, force: true })
        }
    })

    test('a saved off keeps the server down', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t473-off-'))
        const server = new ControlApiServer({ service: stand, store: fakeStore(), appVersion: 't473', homeDir: home })
        try {
            const state = await server.apply({ ...effective({ enabled: false }), port: 0 })
            expect(state.running).toBe(false)
        } finally {
            fs.rmSync(home, { recursive: true, force: true })
        }
    })
})
