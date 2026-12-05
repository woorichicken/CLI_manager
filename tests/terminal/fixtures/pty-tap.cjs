#!/usr/bin/env node
/**
 * Runs a command in its own pty and records what it writes, with the size changes,
 * in the record-claude.cjs format: meta line, { t, b } chunks, { event: 'resize' }.
 * The bytes still go to this terminal untouched — it is `script -r` that also notes
 * each SIGWINCH (BSD script does not), so a recording made inside the app can be
 * replayed with the resizes where they happened (T367).
 *
 *   ELECTRON_RUN_AS_NODE=1 <electron> pty-tap.cjs <out.jsonl> <command…>
 */
const fs = require('fs')
const path = require('path')
const pty = require(path.join(__dirname, '../../../node_modules/node-pty'))

const [out, ...command] = process.argv.slice(2)
if (!out || command.length === 0) {
    console.error('usage: pty-tap.cjs <out.jsonl> <command…>')
    process.exit(2)
}
const started = Date.now()
const log = fs.createWriteStream(out)
const cols = process.stdout.columns || 80
const rows = process.stdout.rows || 24
log.write(JSON.stringify({ meta: true, cmd: command.join(' '), cols, rows, startedAt: new Date(started).toISOString(), epoch: started }) + '\n')

const child = pty.spawn(command[0], command.slice(1), {
    name: process.env.TERM || 'xterm-256color', cols, rows, cwd: process.cwd(), env: process.env, encoding: null
})
child.onData((data) => {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data)
    log.write(JSON.stringify({ t: Date.now() - started, b: bytes.toString('base64') }) + '\n')
    process.stdout.write(bytes)
})
if (process.stdin.isTTY) process.stdin.setRawMode(true)
process.stdin.on('data', (data) => child.write(data))
process.stdout.on('resize', () => {
    const size = { cols: process.stdout.columns, rows: process.stdout.rows }
    log.write(JSON.stringify({ event: 'resize', t: Date.now() - started, ...size }) + '\n')
    child.resize(size.cols, size.rows)
})
child.onExit(({ exitCode }) => {
    log.end(() => process.exit(exitCode ?? 0))
})
