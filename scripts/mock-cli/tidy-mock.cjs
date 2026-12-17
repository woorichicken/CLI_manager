#!/usr/bin/env node
/**
 * A bot's agent for the memory tidy-up test (T602). Reads one prompt per Enter (bracketed paste included) and prints
 * `ANSWER[n]: <first 60 characters>`; every prompt is appended whole to $TIDY_MOCK_LOG.
 *
 * A prompt that asks for a tidy-up (it names .climanager/tidy/draft.json) is answered the way a bot should: read
 * MEMORY.md in the current folder, write a draft — every dated line kept except the ones saying «in progress», which
 * are retired, and one new dated line — then do what `clim bot tidy apply <name>` does: POST the Control API's
 * /v1/bots/<name>/memory/tidy (the discovery file in $CLIMANAGER_HOME). Prints `APPLIED: <before> -> <after>` or
 * `REFUSED: <code>`.
 *
 * Usage: node scripts/mock-cli/tidy-mock.cjs
 */
const fs = require('fs')
const path = require('path')

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
const DRAFT_FILE = '.climanager/tidy/draft.json'
const DATED = /^\s*[-*]\s+(\d{4}-\d{2}-\d{2}.*)$/
const RETIRED_WORDS = 'in progress'
const ANSWER_PREVIEW = 60

let input = ''
let submitted = 0
let pending = ''

const out = (text) => process.stdout.write(text)
const prompt = () => out('> ')

function today() {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function tidy(text) {
    const name = /clim bot tidy apply ([a-z0-9-]+)/.exec(text)?.[1]
    if (!name) return out('REFUSED: no bot name in the prompt\r\n')
    const memory = fs.existsSync('MEMORY.md') ? fs.readFileSync('MEMORY.md', 'utf-8') : ''
    const dated = memory.split(/\r?\n/).map((line) => DATED.exec(line)?.[1]).filter(Boolean)
    const draft = {
        keep: dated.filter((line) => !line.includes(RETIRED_WORDS)),
        retire: dated.filter((line) => line.includes(RETIRED_WORDS)),
        add: [`${today()} Tidied by the mock`]
    }
    fs.mkdirSync(path.dirname(DRAFT_FILE), { recursive: true })
    fs.writeFileSync(DRAFT_FILE, JSON.stringify(draft, null, 2))
    out('DRAFT WRITTEN\r\n')
    const discovery = JSON.parse(fs.readFileSync(path.join(process.env.CLIMANAGER_HOME, 'control-api.json'), 'utf-8'))
    const response = await fetch(`${discovery.url}/v1/bots/${name}/memory/tidy`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 'tidy-mock' },
        body: '{}'
    })
    const answer = await response.json()
    out(response.ok ? `APPLIED: ${answer.linesBefore} -> ${answer.linesAfter}\r\n` : `REFUSED: ${answer.error?.code}\r\n`)
}

function submit() {
    const text = input
    input = ''
    submitted++
    out('\r\n')
    if (process.env.TIDY_MOCK_LOG) fs.appendFileSync(process.env.TIDY_MOCK_LOG, `${text}\n`)
    out(`ANSWER[${submitted}]: ${text.slice(0, ANSWER_PREVIEW)}\r\n`)
    const work = text.includes(DRAFT_FILE) ? tidy(text).catch((error) => out(`REFUSED: ${error.message}\r\n`)) : Promise.resolve()
    void work.then(prompt)
}

function feed(chunk) {
    pending += chunk
    while (pending.length > 0) {
        if (pending.startsWith(PASTE_START)) {
            pending = pending.slice(PASTE_START.length)
            continue
        }
        if (pending.startsWith(PASTE_END)) {
            pending = pending.slice(PASTE_END.length)
            continue
        }
        if (pending[0] === '\x1b' && (PASTE_START.startsWith(pending) || PASTE_END.startsWith(pending))) return
        const ch = pending[0]
        pending = pending.slice(1)
        if (ch === '\r') submit()
        else if (ch === '\x7f') input = input.slice(0, -1)
        else if (ch === '\x03') process.exit(0)
        else if (ch >= ' ' || ch === '\n') {
            input += ch
            out(ch)
        }
    }
}

if (process.stdin.isTTY) process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
process.stdin.on('data', feed)
out('\x1b[?2004h')
out('tidy-mock ready\r\n')
prompt()
