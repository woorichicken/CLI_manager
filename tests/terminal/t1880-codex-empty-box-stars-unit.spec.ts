import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { join } from 'path'
import { gunzipSync } from 'zlib'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/**
 * T1880 — Codex 0.178 draws moving stars (single braille dots) in an empty composer; they were read as a person's draft
 * and every send was refused. `composer-stars.jsonl.gz` is what the real CLI wrote, chunk by chunk (2026-12-28, an empty
 * CODEX_HOME, no network), each with the times keys were pressed. What a person typed or pasted, dots too, stays a draft.
 */
interface Recording { name: string; cols: number; rows: number; keys: number[]; chunks: [number, string][] }

const recordings: Recording[] = gunzipSync(readFileSync(join(__dirname, 'fixtures/codex-178/composer-stars.jsonl.gz')))
    .toString('utf8').trim().split('\n').map((line) => JSON.parse(line))

function openMirror(cols: number, rows: number): { mirror: TerminalMirror; write: (data: string) => Promise<void> } {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols, rows }), hasTerminal: () => true } as never)
    events.emit('created', 's1', cols, rows)
    return { mirror, write: async (data) => {
        events.emit('output', 's1', data)
        await mirror.flush('s1')
    } }
}

async function chatSend(mirror: TerminalMirror): Promise<{ status: string; reason?: string; sent: string[] }> {
    const sent: string[] = []
    const service = new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: undefined, cliToolName: 'codex' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror,
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: async (_id, text) => (sent.push(text), true),
        onChange: () => undefined
    })
    const result = await service.send('s1', 'hello')
    return { status: result.status, ...('reason' in result ? { reason: String(result.reason) } : {}), sent }
}

/** Synchronized output (DEC 2026): between the two the screen is half drawn. */
const REDRAW_START = '\x1b[?2026h'
const REDRAW_END = '\x1b[?2026l'

const EMPTY_AT_THE_END = ['empty-dark', 'empty-light', 'typed-then-cleared', 'sent-then-working', 'shortcuts-open']
const DRAFT_AT_THE_END: Record<string, string> = {
    'one-letter': 'a',
    'one-dot': '⠁',
    'one-dot-light': '⠁',
    'one-dot-alternate-screen': '⠁',
    'one-dot-no-colours': '⠁',
    'narrow-one-dot': '⠁',
    'eight-dots': '⠁⠂⠄⠈⠐⠠⡀⢀',
    'pasted-dots': '⠁ ⠂⠄ ⡀',
    'several-lines': 'first line third ⠐ line'
}

test.describe('T1880 the stars Codex draws in an empty composer are not a draft', () => {
    for (const { name, cols, rows, keys, chunks } of recordings) {
        test(`${name}: empty until the first key, whatever the stars do`, async () => {
            const { mirror, write } = openMirror(cols, rows)
            const firstKey = keys[0] ?? Infinity
            let starScreens = 0
            const readAsDraft: string[] = []
            const afterKeys: string[] = []
            let written = ''
            for (const [at, data] of chunks) {
                await write(data)
                written += data
                const box = mirror.codexInput('s1')
                if (!box || written.lastIndexOf(REDRAW_START) > written.lastIndexOf(REDRAW_END)) continue
                if (at >= firstKey) {
                    afterKeys.push(box.typed)
                    continue
                }
                if (/›.*[⠁⠂⠄⠈⠐⠠⡀⢀]/.test(mirror.tail('s1', rows).join('\n'))) starScreens++
                if (box.typed !== '' || box.typedRows !== 0) readAsDraft.push(`${at}ms ${box.typed}`)
            }
            expect(readAsDraft).toEqual([])
            if (name !== 'one-dot-no-colours') expect(starScreens).toBeGreaterThan(5)

            const typed = mirror.codexInput('s1')?.typed
            if (EMPTY_AT_THE_END.includes(name)) expect(typed).toBe('')
            else if (name === 'first-line-empty') expect(typed).toContain('after')
            else {
                expect(typed).toBe(DRAFT_AT_THE_END[name])
                const appeared = afterKeys.findIndex((text) => text !== '')
                expect(afterKeys.slice(appeared).filter((text) => text === '')).toEqual([])
            }
        })
    }

    test('a Chat send goes in over the stars, and is refused over a dot the person typed', async () => {
        const replay = async (name: string, until: number): Promise<TerminalMirror> => {
            const { cols, rows, chunks } = recordings.find((recording) => recording.name === name)!
            const { mirror, write } = openMirror(cols, rows)
            for (const [at, data] of chunks) if (at < until) await write(data)
            return mirror
        }
        const stars = await replay('one-dot', 4000)
        expect(stars.tail('s1', 35).join('\n')).toMatch(/[⠁⠂⠄⠈⠐⠠⡀⢀]/)
        expect(await chatSend(stars)).toEqual({ status: 'sent', sent: ['hello'] })
        expect(await chatSend(await replay('one-dot', Infinity))).toMatchObject({ status: 'rejected', reason: 'input_busy', sent: [] })
    })

    const TEXT = '238;238;238'
    const STAR = '90;90;92'
    const cell = (colour: string, text: string): string => `\x1b[38;2;${colour}m${text}\x1b[38;2;${TEXT}m`
    const composer = (rest: string): string =>
        `\x1b[38;2;${TEXT};48;2;43;43;46m\x1b[K\r\n\x1b[1m›\x1b[22m${rest}\x1b[K\r\n\x1b[K\x1b[0m\r\n  model\x1b[2;3H`
    const HINT = ' \x1b[2mAsk Codex to do anything\x1b[22m '
    const typedIn = async (screen: string): Promise<string | undefined> => {
        const { mirror, write } = openMirror(80, 12)
        await write(screen)
        return mirror.codexInput('s1')?.typed
    }

    test('anything that is not surely a star is a draft, as before', async () => {
        expect(await typedIn(composer(HINT + cell(STAR, '⠁')))).toBe('')
        const drafts: Record<string, string> = {
            'the text colour itself': HINT + '⠁',
            'brighter than any star': HINT + cell('200;200;201', '⠁'),
            'a colour off the blend': HINT + cell('99;168;248', '⠁'),
            'a letter in the star colour': HINT + cell(STAR, 'a'),
            'two dots in one cell': HINT + cell(STAR, '⠃'),
            'a palette colour': HINT + '\x1b[90m⠁',
            'no placeholder': ' ' + cell(STAR, '⠁'),
            'a letter beside the stars': HINT + 'a' + cell(STAR, '⠁')
        }
        for (const [what, rest] of Object.entries(drafts)) expect(await typedIn(composer(rest)), what).not.toBe('')
    })
})
