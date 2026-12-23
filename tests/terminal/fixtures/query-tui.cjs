// Asks the terminal what an agent CLI asks at startup, then sits at an input line. argv[2]: file that receives
// every byte the terminal sends back. Queries recorded from codex-cli 0.178.0 and Claude Code 2.1.356 (2026-12-23).
const fs = require('fs')
const out = process.argv[2]
const CODEX = '\x1b[>7u\x1b[?u\x1b[8$p\x1b[?1007$p\x1b[c\x1b[6n\x1b]10;?\x1b\\\x1b]11;?\x1b\\'
const CLAUDE = '\x1b[>0q\x1b[?u\x1b]7501;?\x07\x1b[c'
process.stdin.setRawMode(true)
process.stdin.on('data', (data) => fs.appendFileSync(out, data))
process.stdout.write('query-tui ready\r\n' + CODEX + CLAUDE + '\r\n> ')
