/**
 * A first prompt given with the start command, as the real agents take it (decision 0033): Claude Code reads a redirected
 * stdin as its first message and the keyboard from the terminal. `input` is what the mock reads keys from.
 */
const fs = require('fs')
const tty = require('tty')

const redirected = !process.stdin.isTTY
const prompt = redirected ? fs.readFileSync(0, 'utf8').replace(/\n+$/, '') : ''
const input = redirected ? new tty.ReadStream(fs.openSync('/dev/tty', 'r')) : process.stdin

module.exports = { prompt, input }
