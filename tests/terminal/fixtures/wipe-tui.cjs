#!/usr/bin/env node
/**
 * An inline TUI that wipes its screen the ways Claude Code 2.1.337 does (T370).
 *
 * Prints its lines once, then an input box, the cursor in the prompt. Every repaint first erases the
 * screen row by row from the top — ESC[H, then ESC[2K and ESC[1B per row — and then:
 *   c        "compacts": writes only a banner and the box (the lines that were on the screen are gone)
 *   s        the same, the wipe written in three pieces 5 ms apart (three pty reads, well inside the guard's 50 ms hold on a loaded machine)
 *   p        erases all rows but the last one, writes the banner (not a whole-screen wipe)
 *   Ctrl+L   redraws: the tail of its lines and the box again
 *   stdout resize redraws for the new size. An earlier process SIGWINCH listener read the old size (T526, 41 rows after growing to 47).
 *   Ctrl+C   exits
 *
 *   node wipe-tui.cjs [lineCount]
 */
const total = Number(process.argv[2] || 120)
const lines = Array.from({ length: total }, (_, i) => `tui line ${i + 1}`)
const RULE = '─'.repeat(40)
const BOX = [RULE, '❯ ', RULE, '  footer: ready']
const out = (s) => process.stdout.write(s)

function wipe(rows) {
    let frame = '\x1b[H'
    for (let row = 0; row < rows; row++) frame += '\x1b[2K\x1b[1B'
    return frame
}
function redraw() {
    const rows = process.stdout.rows
    const tail = lines.slice(Math.max(0, lines.length - (rows - BOX.length - 1)))
    out(wipe(rows) + '\x1b[H' + [...tail, ...BOX].join('\r\n') + `\x1b[${tail.length + 2};3H`)
}
function banner(label) {
    return '\x1b[H' + [`banner: ${label}`, ...BOX].join('\r\n') + '\x1b[3;3H'
}

process.stdin.setRawMode?.(true)
process.stdin.resume()
process.stdin.on('data', (data) => {
    const key = data.toString()
    if (key.includes('\x03')) process.exit(0)
    const rows = process.stdout.rows
    if (key === 'c') out(wipe(rows) + banner('compacted'))
    if (key === 'p') out(wipe(rows - 1) + banner('partial'))
    if (key === '\x0c') redraw()
    if (key === 's') {
        const frame = wipe(rows)
        const third = Math.floor(frame.length / 3)
        out(frame.slice(0, third))
        setTimeout(() => out(frame.slice(third, 2 * third)), 5)
        setTimeout(() => out(frame.slice(2 * third) + banner('compacted in pieces')), 10)
    }
})
process.stdout.on('resize', redraw)

out([...lines, ...BOX].join('\r\n') + '\r\n')
out('\x1b[3A\r\x1b[2C')
