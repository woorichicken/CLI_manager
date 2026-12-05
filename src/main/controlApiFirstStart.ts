import { existsSync } from 'fs'
import { join } from 'path'
import { ControlApiSettings, DEFAULT_CONTROL_API } from '../shared/types'

/**
 * The AI Control API is on by default for a new install (decision 0005, 2026-12-05).
 *
 * "Default" is decided once, at the first start, by writing `enabled: true` into the saved settings —
 * not by flipping DEFAULT_CONTROL_API. That constant is what an install without a saved value reads,
 * and every install made before this change has none unless the person touched Settings › Agents:
 * flipping it would switch the API on for them on update, unannounced. A saved value, on or off, is
 * never touched here.
 *
 * Test mode never turns it on: every spec starts with a new userData folder, and the default port
 * would collide with the CLI Manager the person is using. A spec that tests this opts in with
 * CLIMANAGER_TEST_FIRST_RUN_API=1 and gets port 0 (a free one).
 */

export const TEST_FIRST_RUN_API_ENV = 'CLIMANAGER_TEST_FIRST_RUN_API'

export interface FirstStartInput {
    /** userData had no config.json before the store was created */
    freshInstall: boolean
    /** CLIMANGER_TEST_USERDATA is set */
    testMode: boolean
    /**
     * app.isPackaged. A dev build (`pnpm dev`) reads its own userData folder, often never made: it is not a new
     * user, and taking 47821 there would leave the installed app's API failing with «port in use».
     */
    packaged: boolean
    /** the spec asked for the first-start default (TEST_FIRST_RUN_API_ENV) — read only in test mode */
    testOptIn: boolean
    saved: Partial<ControlApiSettings> | undefined
}

/** What to save at this start, or null to leave the settings as they are. */
export function controlApiToSeed(input: FirstStartInput): ControlApiSettings | null {
    if (input.saved) return null
    if (!input.freshInstall) return null
    if (input.testMode) return input.testOptIn ? { ...DEFAULT_CONTROL_API, enabled: true, port: 0 } : null
    if (!input.packaged) return null
    return { ...DEFAULT_CONTROL_API, enabled: true }
}

/**
 * A new install is a userData folder without electron-store's config.json. Read it before the store is
 * created: the store writes its defaults to that file in its constructor.
 */
export function isFreshInstall(userDataDir: string): boolean {
    return !existsSync(join(userDataDir, 'config.json'))
}
