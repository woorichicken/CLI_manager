#!/usr/bin/env node
// Draws Claude Code 2.1.357's self-blocking approval (the recorded screen) and counts it down on its own row, as the
// real one does. `1` answers it and opens the next one for another command, `x` lets it expire into an idle input box,
// `o` opens one again.
const fs = require('fs')
const path = require('path')
const screen = fs.readFileSync(path.join(__dirname, 'prompts/claude-2.1.357-timed-rm-110.txt'), 'utf8').replace(/\s+$/, '')
const RULE = '─'.repeat(60)
let dialog = 0
let left = 0
const draw = (text) => process.stdout.write('\x1b[2J\x1b[H' + text.replace(/\n/g, '\r\n'))
const clock = () => `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
const open = () => {
    dialog++
    left = 119
    draw(screen.replaceAll('$D/*', `$D${dialog}/*`).replace(/\d+:\d\d, to/, `${clock()}, to`))
}
const idle = () => {
    left = 0
    draw(`⏺ Not run · permission denied\n\n${RULE}\n❯ \n${RULE}\n  ? for shortcuts`)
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
    const row = screen.split('\n').findIndex((line) => line.includes('automatically block'))
    process.stdout.write(`\x1b[s\x1b[${row + 1};1H ⚠ Claude Code will automatically block this request in ${clock()}, to avoid holding up an unattended session\x1b[u`)
}, 1000)
open()
