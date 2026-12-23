#!/usr/bin/env node
/**
 * The start of Claude Code 2.1.356 and Codex 0.178 as measured on 2026-12-23 (decision 0033): a first prompt from the
 * redirected stdin (Claude) or the last argument (Codex); a trust question that holds it back; Claude's registry, written
 * after that question, and its conversation file, which a restart resumes. Every turn is one line in $AGENT_LOG: how the words came in, and the words.
 *
 * $AGENT_MODE: `trust` asks first · `deaf` starts and leaves the given prompt alone · `quit` ends without taking it
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const given = require('../../../scripts/mock-cli/given-prompt.cjs')

const args = process.argv.slice(3)
const agent = process.argv[2]
process.title = agent
const log = (entry) => fs.appendFileSync(process.env.AGENT_LOG, JSON.stringify(entry) + '\n')
log({ start: args })
if (process.env.AGENT_MODE === 'quit') process.exit(3)

const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
const id = value('--session-id') ?? value('--resume') ?? crypto.randomUUID()
const separator = args.indexOf('--')
const first = agent === 'codex' ? (separator >= 0 ? args[separator + 1] : '') : given.prompt
const registry = path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions', `${process.pid}.json`)
const register = (fields) => {
    if (agent !== 'claude') return
    fs.mkdirSync(path.dirname(registry), { recursive: true })
    fs.writeFileSync(registry, JSON.stringify({ pid: process.pid, sessionId: id, startedAt: Date.now(), kind: 'interactive', entrypoint: 'cli', ...fields }))
}
process.on('exit', () => fs.rmSync(registry, { force: true }))
const conversation = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`)
function record(words) {
    if (agent !== 'claude') return
    fs.mkdirSync(path.dirname(conversation), { recursive: true })
    const entry = { type: 'user', message: { role: 'user', content: words }, uuid: crypto.randomUUID(), parentUuid: null, timestamp: new Date().toISOString(), sessionId: id, cwd: process.cwd() }
    fs.appendFileSync(conversation, JSON.stringify(entry) + '\n')
}

const rule = '─'.repeat(process.stdout.columns || 80)
const mark = agent === 'codex' ? '›' : '❯'
let asking = process.env.AGENT_MODE === 'trust'
let typed = ''
let promptedAt
const box = (text = '') => process.stdout.write(`${rule}\r\n${mark} ${text}\r\n${rule}\r\n  ? for shortcuts\x1b[2A\r\x1b[${2 + text.length}C`)
const clear = () => process.stdout.write('\r\x1b[1A\x1b[J')
function turn(via, words) {
    promptedAt = Date.now()
    register({ status: 'busy', promptedAt })
    log({ via, words })
    record(words)
    process.stdout.write(`${mark} ${words.split('\n')[0]}\r\n\r\n`)
    // Codex keeps no registry: a turn at work shows on its screen, and a real one lasts seconds
    if (agent === 'codex') process.stdout.write('• Working (0s • esc to interrupt)\r\n')
    setTimeout(() => {
        if (agent === 'codex') process.stdout.write('\x1b[1A\x1b[J')
        process.stdout.write('⏺ PONG\r\n\r\n')
        box()
        register({ status: 'idle', promptedAt })
    }, agent === 'codex' ? 1_500 : 60)
}
function begin() {
    register({ status: 'idle' })
    process.stdout.write(`\x1b[?2004h\x1b[2J\x1b[H ${agent} (first-prompt-agent)\r\n\r\n`)
    if (first && process.env.AGENT_MODE !== 'deaf') turn('given', first)
    else box()
}
if (asking) process.stdout.write(`\x1b[2J\x1b[H Trust this folder?\r\n\r\n ❯ No, exit\r\n   Yes, I trust this folder\r\n\r\n enter to confirm · esc to cancel\r\n`)
else begin()

given.input.setRawMode(true)
given.input.setEncoding('utf8')
given.input.on('data', (data) => {
    if (data === '\x03') process.exit(0)
    if (asking) {
        if (data !== '\r') return
        asking = false
        return void begin()
    }
    for (const part of data.replace(/\x1b\[20[01]~/g, '').split(/(\r)/)) {
        if (part === '\r') {
            const words = typed
            typed = ''
            clear()
            if (words) turn('typed', words)
            else box()
        } else if (part && !part.startsWith('\x1b')) {
            typed += part
            clear()
            box(typed)
        }
    }
})
