import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { DictationService, normalizeDictationLocale, parseLocales } from '../../src/main/Dictation'
import { searchSettings } from '../../src/renderer/src/components/settingsIndex'
import type { ChatDictation, DictationEvent } from '../../src/shared/dictation'
import { bundled, mounted } from './fixtures/hook-stand-in'

/**
 * T438 (unit) — Chat dictation language setting:
 *   - normalizeDictationLocale rejects flag injection / whitespace, keeps valid locale tags
 *   - parseLocales parses the helper's `locales` JSON output
 *   - DictationService passes `--locale <id>` to both `status` and `listen` (and omits it for Mac default),
 *     caches status per locale, and queries `locales()` from the helper
 *   - a Chat that still holds the language from before a Save (the Loop tab's) listens in the saved one
 *   - settingsIndex exposes "Dictation language" under Chat
 *   - the real built Swift helper answers `locales` (when built on macOS)
 */

const REPO = path.join(__dirname, '../..')
const FAKE = path.join(__dirname, 'fixtures/fake-dictation.cjs')
const REAL = path.join(REPO, 'native/dictation/bin/climanager-dictation')

const until = async (check: () => boolean, ms = 5_000): Promise<void> => {
    const end = Date.now() + ms
    while (!check()) {
        if (Date.now() > end) throw new Error('timed out')
        await new Promise((resolve) => setTimeout(resolve, 20))
    }
}

const calls = (log: string): string[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [])

test.describe('T438 Dictation language setting (unit)', () => {
    test('normalizeDictationLocale accepts valid tags and rejects unsafe inputs', () => {
        expect(normalizeDictationLocale('en-US')).toBe('en-US')
        expect(normalizeDictationLocale('ko_KR')).toBe('ko_KR')
        expect(normalizeDictationLocale('  zh-Hans-CN  ')).toBe('zh-Hans-CN')
        expect(normalizeDictationLocale('')).toBeUndefined()
        expect(normalizeDictationLocale('   ')).toBeUndefined()
        expect(normalizeDictationLocale(undefined)).toBeUndefined()
        expect(normalizeDictationLocale('--audio-out')).toBeUndefined()
        expect(normalizeDictationLocale('en_US;rm')).toBeUndefined()
    })

    test('parseLocales parses helper output and drops malformed rows', () => {
        expect(
            parseLocales(
                JSON.stringify({
                    type: 'locales',
                    systemLocale: 'ko_KR',
                    locales: [
                        { id: 'en_US', label: 'English (United States)' },
                        { id: '--bad', label: 'Bad' },
                        { id: 'ja_JP', label: '' },
                        { id: 'ko_KR', label: 'Korean (South Korea)' }
                    ]
                })
            )
        ).toEqual({
            systemLocale: 'ko_KR',
            locales: [
                { id: 'en_US', label: 'English (United States)' },
                { id: 'ja_JP', label: 'ja_JP' },
                { id: 'ko_KR', label: 'Korean (South Korea)' }
            ]
        })
        expect(parseLocales('not json')).toEqual({ systemLocale: '', locales: [] })
    })

    test('DictationService passes the configured locale to status and listen, and queries locales()', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t438-'))
        const log = path.join(dir, 'calls.log')
        const prevMode = process.env.FAKE_DICTATION_MODE
        const prevLog = process.env.FAKE_DICTATION_LOG
        const prevUnsupported = process.env.FAKE_DICTATION_UNSUPPORTED_LOCALES
        process.env.FAKE_DICTATION_MODE = 'ok'
        process.env.FAKE_DICTATION_LOG = log
        process.env.FAKE_DICTATION_UNSUPPORTED_LOCALES = 'fr_FR'

        let configuredLocale: string | undefined = undefined
        const events: DictationEvent[] = []
        const service = new DictationService({
            helperPath: () => FAKE,
            platform: 'darwin',
            send: (_owner, event) => events.push(event),
            locale: () => configuredLocale
        } as ConstructorParameters<typeof DictationService>[0])

        try {
            // 1. Default (Mac language): no --locale passed
            const defaultStatus = await service.status()
            expect(defaultStatus).toMatchObject({ available: true, locale: 'ko_KR' })

            // 2. Configured locale: status checks on-device support for that locale (not stale cache!)
            configuredLocale = 'en_US'
            const enStatus = await service.status()
            expect(enStatus).toMatchObject({ available: true, locale: 'en_US' })

            // 3. Unsupported locale: status reports available: false without hitting stale en_US cache
            configuredLocale = 'fr_FR'
            const frStatus = await service.status()
            expect(frStatus).toMatchObject({ available: false, reason: 'unsupported', locale: 'fr_FR' })

            // 4. Listen passes --locale from configured setting
            configuredLocale = 'en_US'
            const started = service.start(1)
            expect(started.status).toBe('started')
            const id = started.status === 'started' ? started.id : -1
            await until(() => events.some((e) => e.type === 'listening'))
            service.stop(1, id)
            await until(() => events.some((e) => e.type === 'ended'))

            // 5. locales() queries helper's locales command
            const listed = await service.locales()
            expect(listed.systemLocale).toBe('ko_KR')
            expect(listed.locales.map((l) => l.id)).toContain('en_US')
            expect(listed.locales.map((l) => l.id)).toContain('ko_KR')

            expect(calls(log)).toEqual([
                'status',
                'status --locale en_US',
                'status --locale fr_FR',
                'listen --locale en_US',
                'stop',
                'end',
                'locales'
            ])
        } finally {
            service.dispose()
            if (prevMode === undefined) delete process.env.FAKE_DICTATION_MODE
            else process.env.FAKE_DICTATION_MODE = prevMode
            if (prevLog === undefined) delete process.env.FAKE_DICTATION_LOG
            else process.env.FAKE_DICTATION_LOG = prevLog
            if (prevUnsupported === undefined) delete process.env.FAKE_DICTATION_UNSUPPORTED_LOCALES
            else process.env.FAKE_DICTATION_UNSUPPORTED_LOCALES = prevUnsupported
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    test('a Chat that did not hear of the Save listens in the saved language', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t438-'))
        const log = path.join(dir, 'calls.log')
        const prevLog = process.env.FAKE_DICTATION_LOG
        process.env.FAKE_DICTATION_LOG = log
        const events: DictationEvent[] = []
        let saved: string | undefined = 'ko_KR'
        const service = new DictationService({ helperPath: () => FAKE, platform: 'darwin', send: (_owner, event) => events.push(event), locale: () => saved })
        const dictation: ChatDictation = {
            status: (...asked) => service.status(...asked),
            start: async (...asked) => service.start(1, ...asked),
            stop: async (id) => service.stop(1, id),
            cancel: async (id) => service.cancel(1, id),
            onEvent: () => () => undefined
        }
        const { useDictation } = bundled<{ useDictation: (options: object) => { available: boolean; toggle: () => void } }>('src/renderer/src/components/ChatView/useDictation.ts')
        const chat = mounted((props: { locale?: string }) => {
            const controls = useDictation({ dictation, sessionId: 's', readBox: () => ({ text: '', start: 0, end: 0 }), write: () => undefined, onError: () => undefined, ...props })
            return { type: 'button', props: { 'data-testid': 'mic', available: controls.available, onClick: controls.toggle } }
        }, { locale: 'ko_KR' })
        try {
            await until(() => chat.byId('mic').available === true)
            saved = 'en_US'
            ;(chat.byId('mic').onClick as () => void)()
            await until(() => events.some((event) => event.type === 'listening'))
            expect(calls(log).filter((call) => call.startsWith('listen'))).toEqual(['listen --locale en_US'])
        } finally {
            service.dispose()
            if (prevLog === undefined) delete process.env.FAKE_DICTATION_LOG
            else process.env.FAKE_DICTATION_LOG = prevLog
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    test('settingsIndex indexes Dictation language under Chat', () => {
        const order = [{ id: 'chat' as const, label: 'Chat' }]
        const byDictation = searchSettings('dictation', order)?.[0]?.matches.map((m) => m.title) ?? []
        expect(byDictation).toContain('Dictation language')
        const byLanguage = searchSettings('language', order)?.[0]?.matches.map((m) => m.title) ?? []
        expect(byLanguage).toContain('Dictation language')
    })

    test('the built Swift helper answers `locales` with on-device locales', () => {
        test.skip(process.platform !== 'darwin' || !fs.existsSync(REAL), 'helper not built (pnpm build:dictation)')
        const out = execFileSync(REAL, ['locales'], { encoding: 'utf8', timeout: 10_000 })
        const parsed = JSON.parse(out.trim()) as { type: string; systemLocale: string; locales: Array<{ id: string; label: string }> }
        expect(parsed.type).toBe('locales')
        expect(typeof parsed.systemLocale).toBe('string')
        expect(Array.isArray(parsed.locales)).toBe(true)
        if (parsed.locales.length > 0) {
            expect(parsed.locales[0].id.length).toBeGreaterThan(0)
            expect(parsed.locales[0].label.length).toBeGreaterThan(0)
            const statusOut = execFileSync(REAL, ['status', '--locale', parsed.locales[0].id], { encoding: 'utf8', timeout: 5_000 })
            const status = JSON.parse(statusOut.trim()) as { type: string; onDevice: boolean }
            expect(status).toMatchObject({ type: 'status', onDevice: true })
        }
    })
})
