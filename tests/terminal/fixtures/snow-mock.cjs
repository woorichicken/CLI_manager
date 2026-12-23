#!/usr/bin/env node
/**
 * Claude Code's idle screen as an agent that never stops redrawing: `snow` lays flakes over the blank rows every 160 ms and
 * takes a prompt (typing clears them), any other word uses glyphs no version is known to draw. T854's app run.
 */
const glyphs = process.argv[2] === 'snow' ? ['⠂', '⡀', '*', '✻'] : ['░', '▒']
const cols = process.stdout.columns || 80
const rows = process.stdout.rows || 24
const at = (row, col, text) => `\x1b[${row};${col}H${text}`
const rule = '─'.repeat(cols)
process.stdout.write('\x1b[?1049h\x1b[2J' + at(2, 2, 'Claude Code') + at(rows - 3, 1, rule) + at(rows - 2, 1, '❯ ') + at(rows - 1, 1, rule) + at(rows, 3, '? for shortcuts') + at(rows - 2, 3, ''))
let tick = 0
let fallen = []
const clear = () => fallen.map(([row, col]) => at(row, col, ' ')).join('')
const snow = setInterval(() => {
    tick++
    const next = [0, 1, 2, 3, 4, 5].map((n) => [4 + ((tick + n * 3) % (rows - 8)), 1 + ((n * 17 + (n ? tick : 0)) % (cols - 2))])
    process.stdout.write('\x1b7' + clear() + next.map(([row, col], n) => at(row, col, glyphs[n % glyphs.length])).join('') + '\x1b8')
    fallen = next
}, 160)
let typed = ''
process.stdin.setRawMode?.(true)
process.stdin.on('data', (data) => {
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
