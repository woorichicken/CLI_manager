import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { join } from 'path'
import { StringDecoder } from 'string_decoder'
import type { TerminalMirror } from '../../../src/main/TerminalMirror'

/**
 * Claude Code 2.1.356's screens, 100x30, full-screen TUI, recorded 2026-12-23.
 *
 * `idle`, `working` and `trust`: an empty HOME and no login, so no snow (`working` waits on a local server that never
 * answers). `snowfall` lays snow over them, modelled on what the server hands the CLI (feature `tengu_mellow_spindle`).
 * `snow-idle` and `snow-turn`: a signed-in account with the real snow — the first 12 s of an idle screen, and 14 s of one
 * before a short turn. It falls as the model has it: every 160 ms, braille dots, `*` and `✻`, on blank cells above the
 * input box, the first column too; never in the box or under it. Typing clears it.
 */
export const COLS = 100
export const ROWS = 30
export const FRAME_MS = 160
export type Recorded = 'idle' | 'working' | 'trust' | 'snow-idle' | 'snow-turn'

const FLAKES = ['⠁', '⠂', '⠄', '⡀', '⠐', '⠠', '⢀', '*', '✻']
const FLAKES_ON_SCREEN = 40

/** The recorded output with its times. A character split between two chunks (the box's rule often is) comes with the second. */
export function recordedChunks(name: Recorded): { t: number; text: string }[] {
    const decoder = new StringDecoder('utf8')
    return readFileSync(join(__dirname, 'claude-356', `${name}.jsonl`), 'utf8').trim().split('\n').slice(1)
        .map((line) => JSON.parse(line) as { t: number; b: string })
        .map(({ t, b }) => ({ t, text: decoder.write(Buffer.from(b, 'base64')) }))
}

export const recorded = (name: Recorded): string => recordedChunks(name).map((chunk) => chunk.text).join('')

/** One frame after another over the screen the mirror shows; `glyphs` other than the snow's for other decoration. */
export function snowfall(events: EventEmitter, mirror: TerminalMirror, id: string, glyphs = FLAKES): { frame: () => void } {
    let seed = 7
    const random = (below: number): number => {
        seed = (seed * 1103515245 + 12345) % 2147483648
        return seed % below
    }
    let fallen: { row: number; col: number }[] = []
    return {
        frame: () => {
            const rows = mirror.screen(id)
            const flakes = new Set(fallen.map(({ row, col }) => `${row}:${col}`))
            const boxTop = rows.findIndex((row) => /^─{20,}/.test(row))
            const last = boxTop > 0 ? boxTop : ROWS
            const next: { row: number; col: number }[] = []
            let out = '\x1b7'
            for (const { row, col } of fallen) out += `\x1b[${row + 1};${col + 1}H `
            for (let n = 0; n < FLAKES_ON_SCREEN; n++) {
                const row = random(last)
                const col = n % 5 === 0 ? 0 : random(COLS - 1)
                const under = rows[row]?.[col] ?? ' '
                if (under !== ' ' && !flakes.has(`${row}:${col}`)) continue
                next.push({ row, col })
                out += `\x1b[${row + 1};${col + 1}H\x1b[38;2;163;169;179m${glyphs[random(glyphs.length)]}\x1b[39m`
            }
            fallen = next
            events.emit('output', id, `${out}\x1b8`)
        }
    }
}
