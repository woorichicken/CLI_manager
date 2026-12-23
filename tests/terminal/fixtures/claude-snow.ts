import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { join } from 'path'
import type { TerminalMirror } from '../../../src/main/TerminalMirror'

/**
 * Claude Code 2.1.356's screens (recorded 2026-12-23 in an empty HOME, 100x30, full-screen TUI, no login: `working` waits
 * on a local server that never answers) with its seasonal snow laid over them.
 *
 * The snow is modelled, not recorded: Claude draws it for a signed-in account only. Its pace (160 ms) and the glyphs `*`
 * and `✻` are the values the server hands the CLI (feature `tengu_mellow_spindle`); the braille dots are as it was
 * reported. Flakes take blank cells above the input box, the first column too.
 */
export const COLS = 100
export const ROWS = 30
export const FRAME_MS = 160
export type Recorded = 'idle' | 'working' | 'trust'

const FLAKES = ['⠁', '⠂', '⠄', '⡀', '⠐', '⠠', '⢀', '*', '✻']
const FLAKES_ON_SCREEN = 40

export function recorded(name: Recorded): string {
    const chunks = readFileSync(join(__dirname, 'claude-356', `${name}.jsonl`), 'utf8').trim().split('\n')
        .map((line) => (JSON.parse(line) as { b?: string }).b)
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk ?? '', 'base64'))).toString('utf8')
}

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
