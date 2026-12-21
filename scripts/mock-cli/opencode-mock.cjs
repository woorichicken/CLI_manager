#!/usr/bin/env node
/**
 * A pretend OpenCode (`opencode`) for the Chat view tests. Its screen follows the real recordings in
 * tests/terminal/fixtures/opencode and the selected schema matches OpenCode 1.18.15 or 2.4.3.
 * It keeps `$XDG_DATA_HOME/opencode/opencode.db` open and sets `OC | <title>` once the session has one.
 *
 * Run it as a program named `opencode` (a one-line launcher `require`s this file) with a Node that has
 * node:sqlite (22.5+).
 *
 *   --session <id> | -s <id> | --session=<id>   open that session (it must be in the store)
 *   OPENCODE_MOCK_VERSION   2 for the v2 storage and screen (defaults to v1)
 *   OPENCODE_MOCK_ID        the id a new session gets (default: random); written with the first prompt
 *   OPENCODE_MOCK_WORK_MS   how long a turn works with the progress bar (default 1500)
 *   OPENCODE_MOCK_GIVE_BACK the next N prompts end without an answer 300ms after Enter and the words go back into
 *                           the composer, as OpenCode 2.5.1 at its provider's limit (QA 12-17 e901c83a); printed
 *                           as `GAVE BACK[n]`
 *
 * Prompts: anything → `ANSWER[n]: <prompt>` · ASK → its question panel (Enter prints `CHOSE: <label>`).
 * While a turn works the first Esc shows `esc again to interrupt`, the second interrupts (`interrupted`).
 * The first line printed is `ARGS: <arguments>`.
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const crypto = require('crypto')
// node:sqlite prints an ExperimentalWarning on load: it would land on the screen the tests read
process.removeAllListeners('warning')
const { DatabaseSync } = require('node:sqlite')

const args = process.argv.slice(2)
const V2 = process.env.OPENCODE_MOCK_VERSION === '2'
const WORK_MS = Number(process.env.OPENCODE_MOCK_WORK_MS) || 1500
// Enters swallowed while text is in the composer (a redraw eating the key): the text stays there
let loseEnters = Number(process.env.OPENCODE_MOCK_LOSE_ENTERS) || 0
let giveBacks = Number(process.env.OPENCODE_MOCK_GIVE_BACK) || 0
let gaveBack = 0
let sessionId = null
for (let i = 0; i < args.length; i++) {
    if (args[i] === '--session' || args[i] === '-s') sessionId = args[i + 1]
    else if (/^--session=/.test(args[i])) sessionId = args[i].split('=')[1]
}
const sessionTable = V2 ? 'session_v2' : 'session'
const dataDir = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opencode')
fs.mkdirSync(dataDir, { recursive: true })
const db = new DatabaseSync(path.join(dataDir, 'opencode.db'))
db.exec('PRAGMA journal_mode = WAL')
db.exec(V2 ? `
CREATE TABLE IF NOT EXISTS session_v2 (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL, directory text NOT NULL,
  title text, version text NOT NULL, revert text, model text, time_created integer NOT NULL, time_updated integer NOT NULL);
CREATE TABLE IF NOT EXISTS session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL,
  time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL, UNIQUE(session_id, seq));
CREATE TABLE IF NOT EXISTS session_part (message_id text NOT NULL, session_id text NOT NULL, ordinal integer NOT NULL,
  type text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL, PRIMARY KEY(message_id, ordinal));
` : `
CREATE TABLE IF NOT EXISTS session (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL, directory text NOT NULL,
  title text NOT NULL, version text NOT NULL, revert text, model text, time_created integer NOT NULL, time_updated integer NOT NULL);
CREATE TABLE IF NOT EXISTS message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
CREATE TABLE IF NOT EXISTS part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
`)
let title = null
if (sessionId) {
    const row = db.prepare(`SELECT title FROM ${sessionTable} WHERE id = ?`).get(sessionId)
    title = row ? row.title : null
}

const cols = () => process.stdout.columns || 110
const MUTED = '\x1b[38;5;8m'
const RESET = '\x1b[m'
const lines = []
const model = { id: 'mock-model', providerID: 'mock' }
let box = ''
let working = false
let escOnce = false
let workTimer = null
let question = null
const countAnswers = V2
    ? "SELECT count(*) AS n FROM session_message WHERE session_id = ? AND type = 'assistant' AND json_extract(data, '$.finish') = 'stop'"
    : "SELECT count(*) AS n FROM message WHERE session_id = ? AND json_extract(data, '$.role') = 'assistant'"
let answers = sessionId ? db.prepare(countAnswers).get(sessionId).n : 0
let sequence = V2 && sessionId ? db.prepare('SELECT coalesce(max(seq), 0) AS n FROM session_message WHERE session_id = ?').get(sessionId).n : 0
let sentPrompt = ''
let clock = Date.now()
const now = () => (clock = Math.max(clock + 1, Date.now()))
const id = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('hex')}`

function setTitle() {
    process.stdout.write(`\x1b]0;${title ? `OC | ${title.length > 40 ? `${title.slice(0, 37)}…` : title}` : 'OpenCode'}\x07`)
}

function message(role, data, parts) {
    const at = now()
    const mid = id('msg')
    const time = { created: at, ...(role === 'assistant' ? { completed: at } : {}) }
    if (V2) {
        const row = role === 'user' ? { time, text: parts[0].text } : { time, content: [], model, ...data }
        db.prepare('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)').run(mid, sessionId, role, ++sequence, at, at, JSON.stringify(row))
        if (role === 'assistant') {
            const insert = db.prepare('INSERT INTO session_part (message_id, session_id, ordinal, type, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
            parts.forEach((part, ordinal) => insert.run(mid, sessionId, ordinal, part.type, at, at, JSON.stringify(part)))
        }
    } else {
        db.prepare('INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)').run(mid, sessionId, at, at, JSON.stringify({ role, time, ...data }))
        const insert = db.prepare('INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)')
        for (const part of parts) {
            const updated = now()
            insert.run(id('prt'), mid, sessionId, updated, updated, JSON.stringify(part))
        }
    }
    db.prepare(`UPDATE ${sessionTable} SET time_updated = ? WHERE id = ?`).run(at, sessionId)
}

function draw() {
    const width = cols()
    const hint = V2 ? 'Ask anything… "Fix broken tests"' : 'Ask anything... "Fix broken tests"'
    const out = ['\x1b[H\x1b[2J', '  OpenCode (mock)', '']
    for (const line of lines.slice(-14)) out.push(line)
    if (question) {
        out.push('', `  ┃  ${question.text}`, '  ┃')
        question.options.forEach((option, index) => out.push(`  ┃  ${index === question.at ? '>' : ' '}${index + 1}. ${option}`))
        out.push('  ┃', '  ┃  ↑↓ select  enter submit  esc dismiss', '  ┃')
    } else {
        // a blank row above the composer, as the real screen has (fixtures/opencode): the last message's `┃` block
        // does not run into the composer's
        out.push('', '  ┃', box ? `  ┃  ${box}` : `  ┃  ${MUTED}${hint}${RESET}`, '  ┃', `  ┃  Build ${MUTED}·${RESET} Mock Model ${MUTED}OpenCode${RESET}`, `  ╹${'▀'.repeat(Math.max(10, width - 6))}`)
        out.push(working ? `   ⬝■■■■■■⬝  ${escOnce ? 'esc again to interrupt' : 'esc interrupt'}     tab agents  ctrl+p commands` : `   ${process.cwd()}     ctrl+p commands`)
    }
    process.stdout.write(out.join('\r\n'))
}

function finish(text) {
    working = false
    escOnce = false
    workTimer = null
    answers++
    const answer = `ANSWER[${answers}]: ${text}`
    const usage = { finish: 'stop', tokens: { input: 10, output: 3, reasoning: 0, cache: { read: 0, write: 0 } } }
    if (V2) {
        if (text === 'List the files here') {
            message('assistant', { finish: 'tool-calls' }, [{
                type: 'tool', id: 'call1', name: 'shell', state: {
                    status: 'completed', input: { command: 'ls -la' }, content: [{ type: 'text', text: 'notes.txt' }], metadata: { exit: 0 }
                }
            }])
        }
        message('assistant', usage, [{ type: 'text', text: answer }])
    } else {
        message('assistant', { modelID: model.id, providerID: model.providerID, ...usage }, [
            { type: 'step-start' }, { type: 'text', text: answer }, { type: 'step-finish', reason: 'stop' }
        ])
    }
    lines.push('', `     ${answer}`, '     ▣  Build · Mock Model · 1.5s')
    if (!title) {
        title = `Mock: ${text}`.slice(0, 60)
        db.prepare(`UPDATE ${sessionTable} SET title = ? WHERE id = ?`).run(title, sessionId)
        setTitle()
    }
    draw()
}

function submit(text) {
    if (!sessionId) {
        sessionId = process.env.OPENCODE_MOCK_ID || `ses_${crypto.randomBytes(12).toString('hex')}`
        const at = now()
        db.prepare(`INSERT INTO ${sessionTable} (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES (?, 'global', 'mock', ?, ?, ?, ?, ?)`).run(sessionId, fs.realpathSync(process.cwd()), `New session - ${new Date(at).toISOString()}`, V2 ? '2.4.3' : '1.18.15', at, at)
    }
    sentPrompt = text
    message('user', { agent: 'build', model: { providerID: model.providerID, modelID: model.id } }, [{ type: 'text', text }])
    lines.push('  ┃', `  ┃  ${text}`, '  ┃')
    if (text.trim() === 'ASK') {
        question = { text: 'Which colour do you prefer?', options: ['Red', 'Blue', 'Type your own answer'], at: 0 }
        draw()
        return
    }
    working = true
    draw()
    if (giveBacks > 0) {
        giveBacks--
        workTimer = setTimeout(() => {
            working = false
            workTimer = null
            lines.push('', `     GAVE BACK[${++gaveBack}]: ${text}`)
            if (!box) box = text
            draw()
        }, 300)
        return
    }
    workTimer = setTimeout(() => finish(text), WORK_MS)
}

process.stdout.write(`ARGS: ${args.join(' ')}\r\n`)
setTitle()
setTimeout(draw, 100)
process.stdout.on('resize', draw)
process.stdin.setRawMode?.(true)
process.stdin.resume()
process.stdin.on('data', (data) => {
    const text = data.toString('utf8')
    if (question) {
        if (text === '\x1b[B') question.at = Math.min(question.at + 1, question.options.length - 1)
        else if (text === '\x1b[A') question.at = Math.max(question.at - 1, 0)
        else if (text === '\r') {
            const chosen = question.options[question.at]
            question = null
            lines.push(`     CHOSE: ${chosen}`)
        } else if (text === '\x1b') {
            question = null
            lines.push('     CHOSE: dismiss')
        }
        draw()
        return
    }
    if (text === '\x03') {
        process.stdout.write('\r\n')
        process.exit(0)
    }
    if (working) {
        if (text === '\x1b') {
            if (!escOnce) {
                escOnce = true
            } else {
                clearTimeout(workTimer)
                working = false
                escOnce = false
                if (V2) {
                    box = sentPrompt
                    lines.splice(-3)
                    db.prepare('DELETE FROM session_message WHERE session_id = ? AND seq = ?').run(sessionId, sequence)
                } else {
                    message('assistant', { modelID: model.id, providerID: model.providerID, error: { name: 'MessageAbortedError', data: { message: 'Aborted' } } }, [{ type: 'step-start' }])
                    lines.push('     ▣  Build · Mock Model · interrupted')
                }
            }
            draw()
        }
        return
    }
    for (const char of text) {
        if (char === '\r') {
            if (box.trim() && loseEnters > 0) {
                loseEnters--
                continue
            }
            const sent = box
            box = ''
            if (sent.trim()) submit(sent)
            else draw()
        } else if (char === '\x7f') {
            box = box.slice(0, -1)
            draw()
        } else if (char === '\x15' || char === '\x0b') {
            box = ''
            draw()
        } else if (char >= ' ') {
            box += char
            draw()
        }
    }
})
