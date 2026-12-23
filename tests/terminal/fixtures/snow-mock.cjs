#!/usr/bin/env node
/**
 * Claude Code's idle screen as an agent that never stops redrawing: `snow` lays flakes over the blank rows every 160 ms and
 * takes a prompt, given with the command or typed (either clears them); any other word uses glyphs no version is known to
 * draw and leaves a given prompt alone. T854's app run. `snow again`: the snow comes back after the answer (T978).
 */
const given = require('../../../scripts/mock-cli/given-prompt.cjs')
const glyphs = process.argv[2] === 'snow' ? ['⠂', '⡀', '*', '✻'] : ['░', '▒']
const cols = process.stdout.columns || 80
const rows = process.stdout.rows || 24
const at = (row, col, text) => `\x1b[${row};${col}H${text}`
const rule = '─'.repeat(cols)
process.stdout.write('\x1b[?1049h\x1b[2J' + at(2, 2, 'Claude Code') + at(rows - 3, 1, rule) + at(rows - 2, 1, '❯ ') + at(rows - 1, 1, rule) + at(rows, 3, '? for shortcuts') + at(rows - 2, 3, ''))
let tick = 0
let fallen = []
const clear = () => fallen.map(([row, col]) => at(row, col, ' ')).join('')
const fall = () => {
    tick++
    const next = [0, 1, 2, 3, 4, 5].map((n) => [4 + ((tick + n * 3) % (rows - 8)), 1 + ((n * 17 + (n ? tick : 0)) % (cols - 2))])
    process.stdout.write('\x1b7' + clear() + next.map(([row, col], n) => at(row, col, glyphs[n % glyphs.length])).join('') + '\x1b8')
    fallen = next
}
const snow = setInterval(fall, 160)
let typed = ''
if (given.prompt && process.argv[2] === 'snow') {
    setTimeout(() => {
        clearInterval(snow)
        process.stdout.write(clear() + at(5, 1, '✻ Working… (1s · esc to interrupt)'))
        setTimeout(() => {
            process.stdout.write(at(5, 1, `\x1b[KANSWER: ${given.prompt}`) + at(rows - 2, 3, ''))
            if (process.argv[3] === 'again') setInterval(fall, 160)
        }, 2000)
    }, 1500)
}
given.input.setRawMode?.(true)
given.input.on('data', (data) => {
    const text = data.toString('utf8')
    if (/^\x1b/.test(text)) return
    clearInterval(snow)
    if (text !== '\r') {
        typed += text
        process.stdout.write(clear() + at(rows - 2, 3, typed))
    } else {
        process.stdout.write(at(5, 1, `ANSWER: ${typed}`) + at(rows - 2, 3, '\x1b[K'))
        typed = ''
    }
})
