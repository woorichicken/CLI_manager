import { expect, test } from '@playwright/test'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { appLog } from '../../src/main/appLog'
import { DictationService } from '../../src/main/Dictation'
import { DICTATION_MAX_SECONDS, type DictationEvent } from '../../src/shared/dictation'

const helper = path.resolve(__dirname, '../../native/dictation/bin/climanager-dictation')
const speechDomain = 'kAFAssistantErrorDomain'
const noSpeech = { errorDomain: speechDomain, errorCode: 1110 }
const busy = { errorDomain: speechDomain, errorCode: 1100 }

function recognize(events: Record<string, string | number | boolean>[]): unknown[] {
    const input = events.map((event) => JSON.stringify(event)).join('\n') + '\n'
    const output = execFileSync(helper, ['recognition-events'], { input, encoding: 'utf8', timeout: 5000 })
    return output.trim().split('\n').map((line) => JSON.parse(line))
}

test.describe('T1575 native dictation across recognition tasks', () => {
    test.skip(process.platform !== 'darwin' || !existsSync(helper), 'macOS helper not built (pnpm build:dictation)')

    test('a final result keeps listening, even when the next phrase starts with the same words', () => {
        expect(recognize([
            { text: 'Try again' },
            { text: 'Try again.', final: true },
            { text: 'Try again.' },
            { stop: true },
            { text: 'Try again. Then continue.', final: true }
        ])).toEqual([
            { action: 'partial', text: 'Try again' },
            { action: 'restart', text: 'Try again.' },
            { action: 'partial', text: 'Try again. Try again.' },
            { action: 'final', text: 'Try again. Try again. Then continue.' }
        ])
    })

    test('no speech before or after words keeps listening and an explicit stop finalizes', () => {
        expect(recognize([
            noSpeech,
            { text: 'Keep the draft' },
            noSpeech,
            { text: 'More words after the next pause' },
            { stop: true },
            noSpeech
        ])).toEqual([
            { action: 'restart', text: '' },
            { action: 'partial', text: 'Keep the draft' },
            { action: 'restart', text: 'Keep the draft' },
            { action: 'partial', text: 'Keep the draft More words after the next pause' },
            { action: 'final', text: 'Keep the draft More words after the next pause' }
        ])
    })

    test('other Speech errors are reported and end recognition', () => {
        expect(recognize([
            { text: 'Keep the draft' },
            { errorDomain: 'kAFAssistantErrorDomain', errorCode: 1700 },
            { text: 'Unexpected continuation' }
        ])).toEqual([
            { action: 'partial', text: 'Keep the draft' },
            { action: 'failure', text: 'Keep the draft', diagnostic: { type: 'recognition-error', domain: speechDomain, code: 1700, restarts: 0 } }
        ])
    })
})

test.describe('T1575 Speech task errors', () => {
    test.skip(process.platform !== 'darwin' || !existsSync(helper), 'macOS helper not built (pnpm build:dictation)')

    test('a busy replacement retries and its result resets the consecutive error count', () => {
        const events = recognize([
            { text: 'Keep this.', final: true },
            busy,
            { text: 'More words.', final: true },
            ...Array(4).fill(busy),
            { text: 'Continue.' },
            { stop: true },
            { text: 'Continue.', final: true }
        ])
        expect(events).toEqual([
            { action: 'restart', text: 'Keep this.' },
            expect.objectContaining({ action: 'retry', text: 'Keep this.', retryAfterMs: 2000 }),
            { action: 'restart', text: 'Keep this. More words.' },
            ...Array(4).fill(expect.objectContaining({ action: 'retry', text: 'Keep this. More words.', retryAfterMs: 2000 })),
            { action: 'partial', text: 'Keep this. More words. Continue.' },
            { action: 'final', text: 'Keep this. More words. Continue.' }
        ])
    })

    test('the fifth consecutive busy replacement fails with the draft and the number of starts', () => {
        const draft = 'Words already heard.'
        const events = recognize([{ text: draft, final: true }, ...Array(6).fill(busy)])
        expect(events).toEqual([
            { action: 'restart', text: draft },
            ...[1, 2, 3, 4].map((restarts) => ({
                action: 'retry', text: draft, retryAfterMs: 2000,
                diagnostic: { type: 'recognition-error', domain: speechDomain, code: 1100, restarts }
            })),
            { action: 'failure', text: draft, diagnostic: { type: 'recognition-error', domain: speechDomain, code: 1100, restarts: 5 } }
        ])
    })

    test('a busy error after stop finalizes the draft and a pending retry cannot restart after the cutoff', () => {
        const original = 'The first words.'
        const draft = 'The first words. The next words.'
        expect(recognize([
            { text: original, final: true }, { text: 'The next words.' }, { stop: true }, busy,
            { text: 'Unexpected continuation' }
        ])).toEqual([
            { action: 'restart', text: original },
            { action: 'partial', text: draft },
            { action: 'final', text: draft }
        ])
        expect(DICTATION_MAX_SECONDS).toBe(300)
        expect(recognize([{ text: original, final: true }, busy, { stop: true }, { text: 'Unexpected continuation' }])).toEqual([
            { action: 'restart', text: original },
            expect.objectContaining({ action: 'retry', text: original, retryAfterMs: 2000 }),
            { action: 'final', text: original }
        ])
    })

    test('the first task and other error numbers do not retry', () => {
        expect(recognize([{ text: 'Keep this.' }, busy])).toEqual([
            { action: 'partial', text: 'Keep this.' },
            { action: 'failure', text: 'Keep this.', diagnostic: { type: 'recognition-error', domain: speechDomain, code: 1100, restarts: 0 } }
        ])
        for (const code of [203, 1101, 1107, 1700]) {
            expect(recognize([{ text: 'Keep this.', final: true }, { errorDomain: speechDomain, errorCode: code }]).at(-1)).toMatchObject({
                action: 'failure', text: 'Keep this.', diagnostic: { domain: speechDomain, code, restarts: 1 }
            })
        }
        expect(recognize([{ text: 'Keep this.', final: true }, { errorDomain: 'kLSRErrorDomain', errorCode: 1100 }]).at(-1)).toMatchObject({
            action: 'failure', text: 'Keep this.', diagnostic: { domain: 'kLSRErrorDomain', code: 1100, restarts: 1 }
        })
    })
})

test('T1575 main writes only allowlisted Speech diagnostics and a normal stop writes none', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'climanager-t1575-'))
    const dir = path.join(home, 'app-log')
    mkdirSync(dir)
    const standIn = path.join(home, 'helper')
    const spoken = 'SyntheticSpokenWords'
    const message = 'SyntheticErrorWords'
    const microphone = 'SyntheticMicName'
    const unknownDomain = 'SyntheticPrivateDomain'
    const lines = (): string => readdirSync(dir).map((name) => readFileSync(path.join(dir, name), 'utf8')).join('')
    appLog.start({ dir, enabled: true, freeBytes: () => Infinity })
    try {
        const run = async (records: object[], stop = false): Promise<DictationEvent[]> => {
            writeFileSync(standIn, `#!/usr/bin/env node
const lines = ${JSON.stringify(records)}
const emit = (event) => console.log(JSON.stringify(event))
emit({ type: 'listening' })
if (${stop}) process.stdin.once('end', () => lines.forEach(emit)).resume()
else lines.forEach(emit)
`, { mode: 0o700 })
            const events: DictationEvent[] = []
            let done: () => void = () => undefined
            const ended = new Promise<void>((resolve) => { done = resolve })
            const service = new DictationService({
                helperPath: () => standIn, platform: 'darwin', send: (_owner, event) => {
                    events.push(event)
                    if (stop && event.type === 'listening') service.stop(1, event.id)
                    if (event.type === 'ended') done()
                }
            })
            try {
                expect(service.start(1).status).toBe('started')
                await ended
                return events
            } finally {
                service.dispose()
            }
        }
        expect(await run([{ type: 'final', text: spoken }], true)).toMatchObject([
            { type: 'listening' }, { type: 'final', text: spoken }, { type: 'ended' }
        ])
        expect(lines()).toBe('')
        expect(await run([
            { type: 'partial', text: spoken },
            { type: 'recognition-error', domain: speechDomain, code: 1100, restarts: 2, message, text: spoken, microphone },
            { type: 'recognition-error', domain: speechDomain, code: 1107, restarts: 3, message },
            { type: 'recognition-error', domain: 'kLSRErrorDomain', code: 201, restarts: 3 },
            { type: 'recognition-error', domain: unknownDomain, code: 203, restarts: 3 },
            { type: 'recognition-error', domain: speechDomain, code: message, restarts: 3 },
            { type: 'error', code: 'recognition_failed', message }
        ])).toMatchObject([{ type: 'listening' }, { type: 'partial', text: spoken }, { type: 'error', message }, { type: 'ended' }])
        expect(lines().split('\n').filter(Boolean).map((line) => JSON.parse(line))).toEqual([
            { at: expect.any(String), event: 'dictation-recognition-error', domain: speechDomain, code: 1100, restarts: 2 },
            { at: expect.any(String), event: 'dictation-recognition-error', domain: speechDomain, code: 1107, restarts: 3 },
            { at: expect.any(String), event: 'dictation-recognition-error', domain: 'kLSRErrorDomain', code: 201, restarts: 3 },
            { at: expect.any(String), event: 'dictation-recognition-error', domain: 'other', code: 203, restarts: 3 }
        ])
        for (const privateText of [spoken, message, microphone, unknownDomain]) expect(lines()).not.toContain(privateText)
    } finally {
        appLog.setEnabled(false)
        rmSync(home, { recursive: true, force: true })
    }
})
