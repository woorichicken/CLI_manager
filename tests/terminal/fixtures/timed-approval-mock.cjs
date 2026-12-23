#!/usr/bin/env node
// Draws Claude Code 2.1.357's self-blocking approval (the recorded dialog) at the pane's width, as the real one does, and
// counts it down. `1` answers it and opens the next one for another command, `x` lets it expire into an idle input box,
// `o` opens one again.
const fs = require('fs')
const path = require('path')
const recorded = fs.readFileSync(path.join(__dirname, 'prompts/claude-2.1.357-timed-rm-110.txt'), 'utf8').replace(/\s+$/, '')
const lines = recorded.slice(recorded.search(/^─{8,}$/m)).split('\n')
const RULE = '─'.repeat(60)
let dialog = 0
let left = 0
const draw = (rows) => process.stdout.write('\x1b[2J\x1b[H' + rows.join('\r\n'))
const clock = () => `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
const fit = (line, width) => {
    if (/^[─╌]+$/.test(line)) return [line.slice(0, width)]
    const rows = []
    while (line.length > width) {
        const cut = line.lastIndexOf(' ', width)
        rows.push(line.slice(0, cut))
        line = ` ${line.slice(cut + 1)}`
    }
    return [...rows, line]
}
const show = () => draw(lines.flatMap((line) => fit(
    line.replaceAll('$D/*', `$D${dialog}/*`).replace(/\d+:\d\d, to/, `${clock()}, to`), (process.stdout.columns || 80) - 1
)))
const open = () => {
    dialog++
    left = 119
    show()
}
const idle = () => {
    left = 0
    draw(['⏺ Not run · permission denied', '', RULE, '❯ ', RULE, '  ? for shortcuts'])
}
process.stdin.setRawMode?.(true)
process.stdin.on('data', (data) => {
    const key = data.toString()
    if (key === '1' || key === 'o') open()
    if (key === 'x') idle()
    if (key === '\x03') process.exit(0)
})
setInterval(() => {
    if (left === 0) return
    left--
    show()
}, 1000)
open()
