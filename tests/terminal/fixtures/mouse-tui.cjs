#!/usr/bin/env node
// A full-screen program that asks for the mouse the way Codex 0.178 does in its main view (measured 12-21):
// ?1049h, then ?1000h ?1002h ?1003h ?1006h. Every report (or other byte) is appended to the log (argv[2]) as one
// JSON line, with the wheel reports told apart by encoding — SGR (`ESC [ < 64 ;`) or the default X10 one (`ESC [ M`).

const fs = require('fs')

const log = process.argv[2]
if (!log) {
    process.stderr.write('usage: mouse-tui.cjs <log>\n')
    process.exit(2)
}

function kindOf(report) {
    const sgr = /^\x1b\[<(\d+);/.exec(report)
    if (sgr) return sgr[1] === '64' ? 'sgr-wheel-up' : sgr[1] === '65' ? 'sgr-wheel-down' : 'sgr-other'
    if (report.startsWith('\x1b[M')) {
        const button = report.charCodeAt(3) - 32
        return button === 64 ? 'x10-wheel-up' : button === 65 ? 'x10-wheel-down' : 'x10-other'
    }
    if (report === '\x1b[A' || report === '\x1bOA') return 'arrow-up'
    if (report === '\x1b[B' || report === '\x1bOB') return 'arrow-down'
    return 'other'
}

// SGR reports end in M or m; a default-encoding report is ESC [ M and three bytes.
function reportsOf(chunk) {
    return chunk.match(/\x1b\[<[\d;]+[Mm]|\x1b\[M[\s\S]{3}|\x1b(?:\[|O)[AB]|[\s\S]/g) ?? []
}

let wheels = 0
function draw() {
    process.stdout.write(`\x1b[H\x1b[2JMOUSE-TUI READY\r\nwheels ${wheels}\r\n`)
}

process.stdout.write('\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h')
draw()
process.stdin.setRawMode(true)
process.stdin.setEncoding('latin1')
process.stdin.on('data', (data) => {
    if (data === '\x03') {
        process.stdout.write('\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1049l')
        process.exit(0)
    }
    let lines = ''
    for (const report of reportsOf(data)) {
        const kind = kindOf(report)
        lines += JSON.stringify({ kind, bytes: report }) + '\n'
        if (kind.includes('wheel')) wheels += 1
    }
    fs.appendFileSync(log, lines)
    draw()
})
