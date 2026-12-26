import { expect, test } from '@playwright/test'
import { execFileSync } from 'child_process'
import { existsSync } from 'fs'
import path from 'path'

const helper = path.resolve(__dirname, '../../native/dictation/bin/climanager-dictation')
const noSpeech = { errorDomain: 'kAFAssistantErrorDomain', errorCode: 1110 }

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
            { action: 'failure', text: 'Keep the draft' }
        ])
    })
})
