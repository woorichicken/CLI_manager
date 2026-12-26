#!/usr/bin/env node
// An agent as a terminal sees it: raw mode, and each line it is given said back as JSON. Ends on «bye».
// An Enter pressed before raw mode is on arrives as \n: the terminal turns it into one until then (icrnl).
const say = (o) => process.stdout.write(`\r\nAGENT ${JSON.stringify(o)}\r\n`)
process.stdin.setRawMode(true)
let line = ''
process.stdin.on('data', (data) => {
    for (const char of String(data)) {
        if (char === '\x15') line = ''
        else if (char !== '\r' && char !== '\n') line += char
        else {
            say({ line })
            if (line === 'bye') process.exit()
            line = ''
        }
    }
})
say({ args: process.argv.slice(2), pid: process.pid, cwd: process.cwd() })
