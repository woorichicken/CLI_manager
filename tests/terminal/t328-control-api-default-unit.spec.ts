import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { controlApiToSeed, isFreshInstall } from '../../src/main/controlApiFirstStart'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'

/**
 * T328 AI Control API on by default for a new install (decision 0005, 2026-12-05) — no Electron.
 *
 * Only a new install is turned on: a config.json that already exists keeps what it says, and an existing
 * config.json without a `controlApi` key keeps the old default (off). Test mode never turns it on unless a
 * spec opts in, and then on port 0 — a spec must not take 47821 from the CLI Manager the person is using.
 *
 * Old code: the module does not exist. The rows «existing install stays off», «saved value kept» and «test
 * mode off» pass on old code by nature — they guard against a build that only flips DEFAULT_CONTROL_API.
 */

const ON = { ...DEFAULT_CONTROL_API, enabled: true }

test.describe('T328 Control API first start', () => {
    test('a new install is turned on, on the default port', () => {
        expect(controlApiToSeed({ freshInstall: true, testMode: false, packaged: true, testOptIn: false, saved: undefined }))
            .toEqual({ enabled: true, port: 47821, aiFolderName: 'AI Work' })
    })

    test('an existing install without a saved value keeps the old default (off)', () => {
        expect(controlApiToSeed({ freshInstall: false, testMode: false, packaged: true, testOptIn: false, saved: undefined })).toBeNull()
        // and the constant such an install falls back to stays off — flipping it would switch them on on update
        expect(DEFAULT_CONTROL_API.enabled).toBe(false)
    })

    test('a saved value is never touched, on or off', () => {
        for (const freshInstall of [true, false]) {
            for (const saved of [
                { enabled: false, port: 47821, aiFolderName: 'AI Work' },
                { enabled: true, port: 50000, aiFolderName: '' },
                { enabled: false, port: 50001, aiFolderName: 'Mine' }
            ]) {
                expect(controlApiToSeed({ freshInstall, testMode: false, packaged: true, testOptIn: false, saved })).toBeNull()
                expect(controlApiToSeed({ freshInstall, testMode: true, packaged: false, testOptIn: true, saved })).toBeNull()
            }
        }
    })

    test('test mode stays off unless a spec opts in, and then on port 0', () => {
        expect(controlApiToSeed({ freshInstall: true, testMode: true, packaged: false, testOptIn: false, saved: undefined })).toBeNull()
        expect(controlApiToSeed({ freshInstall: true, testMode: true, packaged: false, testOptIn: true, saved: undefined }))
            .toEqual({ ...ON, port: 0 })
        expect(controlApiToSeed({ freshInstall: false, testMode: true, packaged: false, testOptIn: true, saved: undefined })).toBeNull()
        // the opt-in means nothing outside test mode: a packaged app seeds the real default port
        expect(controlApiToSeed({ freshInstall: true, testMode: false, packaged: true, testOptIn: true, saved: undefined })).toEqual(ON)
    })

    test('a dev build is never a new user: its own fresh userData stays off', () => {
        expect(controlApiToSeed({ freshInstall: true, testMode: false, packaged: false, testOptIn: false, saved: undefined })).toBeNull()
        expect(controlApiToSeed({ freshInstall: true, testMode: false, packaged: false, testOptIn: true, saved: undefined })).toBeNull()
    })

    test('a new install is a userData folder without config.json', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't328-'))
        try {
            expect(isFreshInstall(dir)).toBe(true)
            expect(isFreshInstall(path.join(dir, 'not-made-yet'))).toBe(true)
            fs.writeFileSync(path.join(dir, 'config.json'), '{}')
            expect(isFreshInstall(dir)).toBe(false)
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })
})
