#!/usr/bin/env node
/**
 * A pretend agent for the Chat view tests (T73). It draws a Claude Code (or
 * Codex) style screen AND writes the agent's transcript file the way the real
 * CLI does, so a test can check the whole loop: a message sent from the chat
 * reaches this terminal, the turn is recorded, the chat shows it.
 *
 *   --transcript <file>   jsonl to append (Claude: projects/<slug>/<id>.jsonl, Codex: rollout-…-<id>.jsonl)
 *   --agent claude|codex  record and screen format (default claude)
 *   --work-ms N           how long a turn "works" with the spinner (default 1200)
 *   --user-delay-ms N     write a submitted prompt to the transcript N ms late (default 0)
 *   --name <text>         a session renamed with /rename: Claude Code writes the name into the input box's top rule
 *   --spinner 318         Claude Code 2.1.318's spinner row: no "esc to interrupt" — `✳ Galloping… (3s · ↓ 120 tokens)`
 *                         (recorded 2026-11-05, 4359b4ee)
 *   --mode-row <text>     the row under the input box (default `⏵⏵ accept edits on`); `none` draws no row
 *   --permission-mode <m> what a prompt records as `permissionMode` (Claude Code 2.1.3xx: default, plan, auto, …)
 *   --suggest <text>      (Claude) a next-prompt suggestion in the empty input box, drawn as Claude Code 2.1.3xx draws it:
 *                         its cursor inverse on the first letter, the rest dim (T19 · T88 edge-audit 2). Typing hides it,
 *                         Tab takes it into the box (as Claude does), a submitted prompt drops it (ba2ae0cb, T143)
 *   --restore-on-esc      (Claude) Esc while the turn works puts the sent prompt back in the input box, as Claude Code
 *                         does when a turn is stopped before it answered (682ea4de, T156)
 *   --quiet-stop          (Claude) that Esc records no "[Request interrupted by user]" — the prompt stays the record's last
 *                         entry, as on the reported 2.1.3xx screen (f49af50a: no «Stopped» under the returned prompt, T202)
 *   --wrap-box            (Claude) the input box word-wraps a long prompt over rows (the next row two spaces in) and shows a
 *                         prompt's line breaks as rows, and Ctrl+U clears only the row the cursor is on — Claude Code
 *                         2.1.332 measured 11-29 (f49af50a r2: Stop's returned prompt over several rows, T202)
 *   --paste-placeholder   (Claude) a paste with a line break, or longer than 800 characters, stands in the input box as
 *                         `[Pasted text #n +L lines]` (Claude Code folds a long paste so); the words go out whole on Enter
 *   --lose-enters N       (Claude) the next N Enters pressed while the box holds a paste placeholder do nothing — the
 *                         message stays in the box unsent (019248e1: a long Chat message neither sent nor kept). Counted
 *                         over the whole run, so a later send goes through once N are spent
 *   --drop-enters N       (any agent) the next N Enters pressed on a typed message do nothing — the message stays in the
 *                         box unsent — a lost Enter, which a send must press again (T305: Codex's `›` was not rechecked)
 *   --give-back N         (any agent) the next N messages end without an answer 300ms after Enter and the words go back
 *                         into the input box — OpenCode 2.5.1 after a turn its provider refused (QA 12-17 e901c83a);
 *                         printed as `GAVE BACK[n]`
 *   --continue            new records follow the transcript's last entry (a resumed session), so its history stays on the branch
 *   --show-args           print the start's own arguments (`ARGS: --resume <id> --fork-session`) — what the app typed after
 *                         the saved command (T117 Fork)
 *   --fresh-transcript <file>  a start that is not a plain resume (`--fork-session`, Codex `fork`, no `--resume`) writes its
 *                         records here instead of --transcript: a fork is a new conversation, the parent's file stays as it was
 *   --registry            a plain resume (`--resume <id>`) registers <id> in CLAUDE_CONFIG_DIR/sessions as Claude Code does, so the
 *                         app finds the resumed conversation (a resumed bot, T615)
 *   --copy-transcript     a fork copies the parent's records into a unique sibling transcript, retaining their timestamps
 *                         and UUIDs, then writes its own records there. Registers the child under the explicitly supplied
 *                         CLAUDE_CONFIG_DIR; --fresh-transcript also receives new records only (T117 thread panel).
 *                         The child has the id of `--session-id <id>` when the app gave one, as in Claude Code (T615).
 *   --fork-file-on-first  with --copy-transcript: the child's file appears with its first record, not at start. Claude
 *                         Code 2.1.353 registers a `--fork-session` child's new id at once and writes no file until the
 *                         first message (fb-1220 2025aa5c, measured 25 s with none)
 *
 *   --says <text>         what a plain turn answers, instead of the echo and its table (T1822)
 *   --question <q|a|about a|b|about b>  the words of the QUESTION menu (T1822)
 *
 * A paste of more than 3 lines or 800 characters is recorded inside `<pasted_content>` (Claude), and one that opens with
 * `/name` is then plain words: Claude Code 2.1.353 ran a skill from 3 lines, not from 5 or 15.
 *
 * Prompts:
 *   ASK       a permission question. The layout is copied from a real Claude Code 2.1.312 screen
 *             (fb-1029b evidence/permission-prompt-claude-2.1.312.txt): one rule on top, the command
 *             between dashed rules, "Do you want to proceed?", four options, "Esc to cancel · Tab to amend".
 *             Codex: its folder-trust dialog (the words CLI Manager already reads, TerminalMirror).
 *   ASKLATER  the same question after the turn has worked for --work-ms, as a real agent asks: the box is
 *             seen empty first. (ASK draws it with the Enter, so whether the text went in cannot be seen.)
 *   QUESTION  an AskUserQuestion menu, copied from the real 2.1.312 screen (askuserquestion evidence):
 *             tab title, question, options with descriptions, "Type something.", a rule, "Chat about this".
 *   FORM      (Claude) two questions under tabs, copied from real 2.1.319 screens (fixtures/prompts/claude-2.1.319-*):
 *             "Which color?" (single), "Which fruits?" (multiple choice: Enter ticks a row, Enter on its Submit
 *             row goes on), then "Ready to submit your answers?". Submitting prints `CHOSE: submit color=…; fruits=…`.
 *   FORM4     (Claude) four questions under tabs whose options carry previews, as 2.1.330 draws them (f7bff999, modelled on
 *             the reported screen — fixtures/prompts/claude-2.1.330-ask-four-tabs-preview.txt): a «│» question over two
 *             rows, «(Recommended)» wrapped under the first label, the highlighted option's preview in a box to the right,
 *             «Notes: press n to add notes», a rule, «Chat about this», then the key hint. Enter picks and goes to the next
 *             tab; after the last, «Ready to submit your answers?». Submitting prints `CHOSE: submit4 <a>; <b>; <c>; <d>`.
 *   FORM2     (Claude) two questions under tabs as 2.1.336 draws them (4a695796, recorded — fixtures/prompts/claude-2.1.336-*):
 *             a «│» question, options with descriptions, «Type something.», a rule, «Chat about this», the key hint; the
 *             Submit tab is «Review your answers», the answers, «1. Submit answers · 2. Cancel» — no question line and
 *             no key hint. Submitting prints `CHOSE: submit2 <a>; <b>`.
 *   PLANOK    (Claude) the plan approval of 2.1.319 (ExitPlanMode); "Tell Claude what to change" takes typed words.
 *   APPROVE   (Codex) its command approval of 0.166.0; Esc picks "No …" (`CHOSE: esc`).
 *   MCPOK     (Claude) an MCP server's Accept / Decline (elicitation with no fields), copied from a real 2.1.319
 *             screen (fixtures/prompts/claude-2.1.319-mcp-elicitation.txt): ↑/↓ go round the two, Enter prints
 *             `CHOSE: accept` / `CHOSE: decline`, Esc `CHOSE: cancel` — the keys measured with a test MCP server.
 *   ASKCX     (Codex) request_user_input with two questions, as 0.166.0 draws it (fixtures/prompts/codex-0.166-question-*):
 *             Enter answers the highlighted row; on "None of the above" Tab opens a notes line. The last answer
 *             prints `CHOSE: ask color=…; size=…` (a note as `size=None of the above (note: …)`).
 *   LIMIT     (Codex) a turn the usage limit stopped, as codex-cli 0.171 does (probe 2026-11-23, fb-1123): records
 *             `task_complete` with `error`, prints the red reason, then asks «Approaching rate limits — Switch to
 *             gpt-6-luna?» (three options; Enter prints `CHOSE: <label>`, Esc closes it).
 *   PLAN      a TodoWrite call (3 steps, 1 done, 1 in progress), then an answer.
 *   TABLE     answers with a five-column table wider than a phone (Korean cells).
 *   FRUITS    (Codex) answers with a three-row table and draws it as codex-cli 0.166.0 does — `━` under the
 *             header, `────────  ────────` between rows (fb-1117 1d15e1c2: two of those read as an input box).
 *   SUGGEST <text>  (Claude) answers, then suggests <text> in the empty box; bare `SUGGEST` answers with no suggestion.
 *   LINK <id> answers with a session link to <id>'s first 8 characters, in backticks and in a sentence (b2020233).
 *   /name …   (Claude) a skill: records the 2.1.318 echo (no <command-args> when sent bare) and its body, then answers.
 *   /model X  (Claude) records the command and "Set model to `X 5`", as Claude Code 2.1.3xx does; the next
 *             answers name that model. Bare `/model`, `/config`: a panel only the terminal shows (Esc closes it).
 *   anything else: the turn works for --work-ms, then answers "Echo: <text>" with a small table.
 * Arrows move the highlighted option; Enter picks it and prints `CHOSE: <label>` (or `CHOSE: custom <text>`).
 * Every submitted prompt prints `ANSWER[n]: <text>` (a reply thread's first one also `BRIEF[n]: received` — the app's brief
 * line is recorded with it and taken off what the mock acts on). Enter while a turn works holds the text (`HELD: <text>`)
 * and submits it when the turn ends, as Claude Code queues it. Esc while a turn works stops it (`INTERRUPTED`),
 * recording "[Request interrupted by user]" as Claude Code does.
 * Answers record a model (`claude-opus-5-5`, effort `high`, usage) — Codex: a turn_context (gpt-6-luna,
 * medium) and a token_count with its window.
 */
const fs = require('fs')
const crypto = require('crypto')
const path = require('path')
const given = require('./given-prompt.cjs')

/** the mock's own options; the rest of argv is what the app typed after the saved command */
const OWN_VALUE_FLAGS = new Set(['--transcript', '--agent', '--work-ms', '--user-delay-ms', '--name', '--spinner', '--mode-row', '--permission-mode', '--fresh-transcript', '--suggest', '--lose-enters', '--drop-enters', '--give-back', '--start-delay-ms', '--says', '--question'])
const OWN_FLAGS = new Set(['--continue', '--show-args', '--copy-transcript', '--paste-placeholder', '--registry', '--fork-file-on-first'])
const START_ARGS = []
// what follows a `--` that is not an option's value is text, as in Claude Code
let end = 2
for (; end < process.argv.length && process.argv[end] !== '--'; end++) {
    if (OWN_VALUE_FLAGS.has(process.argv[end])) end++
    else if (!OWN_FLAGS.has(process.argv[end])) START_ARGS.push(process.argv[end])
}
const OPTIONS = process.argv.slice(0, end)
const arg = (name, fallback) => {
    const index = OPTIONS.indexOf(name)
    return index > 0 ? OPTIONS[index + 1] : fallback
}
const MENU_WORDS = arg('--question', '어떤 색이 좋아?|빨강|빨간색을 선택합니다|파랑|파란색을 선택합니다').split('|')
const FORKED = START_ARGS.includes('--fork-session') || START_ARGS[0] === 'fork'
const PLAIN_RESUME = !FORKED && (START_ARGS.includes('--resume') || START_ARGS[0] === 'resume')
const FRESH_TRANSCRIPT = arg('--fresh-transcript')
const SOURCE_TRANSCRIPT = arg('--transcript')
const COPY_CHILD = OPTIONS.includes('--copy-transcript') && !PLAIN_RESUME
const GIVEN_ID = START_ARGS.includes('--session-id') ? START_ARGS[START_ARGS.indexOf('--session-id') + 1] : undefined
const SESSION_ID = COPY_CHILD ? GIVEN_ID ?? crypto.randomUUID() : 'mock'
/** the copied records a --fork-file-on-first child writes with its first record */
let pendingForkRecords = null
const TRANSCRIPT = COPY_CHILD ? path.join(path.dirname(SOURCE_TRANSCRIPT), `${SESSION_ID}.jsonl`) : FRESH_TRANSCRIPT && !PLAIN_RESUME ? FRESH_TRANSCRIPT : SOURCE_TRANSCRIPT
if (COPY_CHILD) {
    // Never default to the real agent directory: the test must explicitly supply its isolated registry.
    if (!process.env.CLAUDE_CONFIG_DIR) throw new Error('--copy-transcript requires an isolated CLAUDE_CONFIG_DIR')
    const records = FORKED && fs.existsSync(SOURCE_TRANSCRIPT)
        ? fs.readFileSync(SOURCE_TRANSCRIPT, 'utf8').split('\n').filter(Boolean).map((line) => ({ ...JSON.parse(line), sessionId: SESSION_ID }))
        : []
    if (OPTIONS.includes('--fork-file-on-first')) pendingForkRecords = records
    else fs.writeFileSync(TRANSCRIPT, records.map((entry) => JSON.stringify(entry) + '\n').join(''))
    const registryDir = path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions')
    fs.mkdirSync(registryDir, { recursive: true })
    const registry = path.join(registryDir, `${process.pid}.json`)
    fs.writeFileSync(registry, JSON.stringify({ pid: process.pid, sessionId: SESSION_ID, startedAt: Date.now(), kind: 'interactive' }))
    process.on('exit', () => { try { fs.unlinkSync(registry) } catch {} })
}
if (OPTIONS.includes('--registry') && PLAIN_RESUME && START_ARGS[0] !== 'resume') {
    if (!process.env.CLAUDE_CONFIG_DIR) throw new Error('--registry requires an isolated CLAUDE_CONFIG_DIR')
    const resumed = START_ARGS[START_ARGS.indexOf('--resume') + 1]
    const registryDir = path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions')
    fs.mkdirSync(registryDir, { recursive: true })
    const registry = path.join(registryDir, `${process.pid}.json`)
    fs.writeFileSync(registry, JSON.stringify({ pid: process.pid, sessionId: resumed, startedAt: Date.now(), kind: 'interactive' }))
    process.on('exit', () => { try { fs.unlinkSync(registry) } catch {} })
}
const AGENT = arg('--agent', 'claude')
const WORK_MS = Number(arg('--work-ms', '1200'))
/** how long a submitted prompt takes to reach the transcript (Claude Code writes it at once; a slow disk does not) */
const USER_DELAY_MS = Number(arg('--user-delay-ms', '0'))
const NAME = arg('--name')
const SPINNER_318 = arg('--spinner') === '318'
const MODE_ROW = arg('--mode-row', '⏵⏵ accept edits on')
const PERMISSION_MODE = arg('--permission-mode')
/** the dim next-prompt suggestion the empty box shows now (Claude), or null */
let suggestion = AGENT === 'codex' ? null : arg('--suggest') ?? null
/** set by a SUGGEST prompt: the suggestion the turn's end puts up */
let nextSuggestion = null
let workStartedAt = 0
const PASTE_PLACEHOLDER = OPTIONS.includes('--paste-placeholder') && AGENT !== 'codex'
const WRAP_BOX = OPTIONS.includes('--wrap-box') && AGENT !== 'codex'
/** Enters still to drop while the box holds a paste placeholder (--lose-enters) */
let enterLosses = Number(arg('--lose-enters', '0'))
/** Enters still to drop on any typed message (--drop-enters) */
let enterDrops = Number(arg('--drop-enters', '0'))
/** Messages still to give back unanswered (--give-back) */
let giveBacks = Number(arg('--give-back', '0'))
const GIVE_BACK_MS = 300
/** placeholder → the pasted words it stands for */
const pastes = new Map()
const PASTE_FOLD_CHARS = 800
const PASTE_PLAIN_LINES = 3
/** pastes Claude Code records as quoted text */
const quotedPastes = new Set()
const PASTE_TOKEN = /\[Pasted text #\d+ \+\d+ lines\]/g
const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
const FRAMES = ['✻', '✢', '✳', '∗']

const out = (text) => process.stdout.write(text)
const cols = () => Math.max(40, Math.min(process.stdout.columns || 100, 200))
const rows = () => Math.max(12, process.stdout.rows || 30)

let history = [] // lines above the input area
/** CHAT_MOCK_DRAFT_FILE: when that file exists, the input box starts holding its text, as if someone left it there */
let input = (() => {
    try {
        return process.env.CHAT_MOCK_DRAFT_FILE ? fs.readFileSync(process.env.CHAT_MOCK_DRAFT_FILE, 'utf8').trim() : ''
    } catch {
        return ''
    }
})()
let inPaste = false
let pasteBuffer = ''
let submitted = 0
let busy = false
let spinner = 0
/** the open menu: { kind, options: [{label, description?, custom?}], selected, customText } */
let menu = null
let lastUuid = null
if ((OPTIONS.includes('--continue') || COPY_CHILD || PLAIN_RESUME) && TRANSCRIPT && fs.existsSync(TRANSCRIPT)) {
    const lines = fs.readFileSync(TRANSCRIPT, 'utf8').split('\n').filter(Boolean)
    if (lines.length > 0) lastUuid = JSON.parse(lines[lines.length - 1]).uuid ?? null
}
if (pendingForkRecords && pendingForkRecords.length > 0) lastUuid = pendingForkRecords[pendingForkRecords.length - 1].uuid ?? null
/** a panel only the terminal shows (bare /model, /config), closed by Esc */
let panel = null
/** text submitted while a turn works, sent when it ends */
const held = []
let workTimer = null
let workSpin = null
let claudeModel = 'claude-opus-5-5'
/** what `/effort <level>` set (Claude Code 2.1.332 answers «Set effort level to <level> (saved as your default …)») */
let claudeEffort = 'high'
const CLAUDE_NAMES = { opus: ['Opus 5.5', 'claude-opus-5-5'], sonnet: ['Sonnet 5', 'claude-sonnet-5'], haiku: ['Haiku 4.5', 'claude-haiku-4-5'], default: ['Opus 5.5', 'claude-opus-5-5'] }

function record(entry) {
    if (!TRANSCRIPT) return
    if (pendingForkRecords) {
        fs.writeFileSync(TRANSCRIPT, pendingForkRecords.map((copied) => JSON.stringify(copied) + '\n').join(''))
        pendingForkRecords = null
    }
    const line = JSON.stringify(entry) + '\n'
    fs.appendFileSync(TRANSCRIPT, line)
    if (COPY_CHILD && FRESH_TRANSCRIPT) fs.appendFileSync(FRESH_TRANSCRIPT, line)
}
function now() {
    return new Date().toISOString()
}
let tokens = 12000
function usage() {
    tokens += 3500
    return { input_tokens: 4, cache_creation_input_tokens: 500, cache_read_input_tokens: tokens, output_tokens: 120 }
}
function claudeEntry(type, message, extra = {}) {
    const uuid = crypto.randomUUID()
    const entry = { type, message, uuid, parentUuid: lastUuid, timestamp: now(), sessionId: SESSION_ID, cwd: '/masked', ...extra }
    lastUuid = uuid
    record(entry)
}
function recordUser(text) {
    if (USER_DELAY_MS > 0) return void setTimeout(() => writeUser(text), USER_DELAY_MS)
    writeUser(text)
}
function writeUser(text) {
    if (AGENT === 'codex') {
        record({ timestamp: now(), type: 'event_msg', payload: { type: 'user_message', message: text, kind: 'plain' } })
        record({ timestamp: now(), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
    } else {
        claudeEntry('user', { role: 'user', content: text }, PERMISSION_MODE ? { permissionMode: PERMISSION_MODE } : {})
    }
}
function recordAnswer(text) {
    if (AGENT === 'codex') {
        record({ timestamp: now(), type: 'turn_context', payload: { cwd: '/masked', model: 'gpt-6-luna', effort: 'medium', summary: 'none' } })
        record({ timestamp: now(), type: 'event_msg', payload: { type: 'agent_message', message: text, phase: 'final_answer' } })
        tokens += 3500
        record({ timestamp: now(), type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: tokens }, model_context_window: 200000 } } })
        record({ timestamp: now(), type: 'event_msg', payload: { type: 'task_complete' } })
    } else {
        claudeEntry('assistant', { role: 'assistant', model: claudeModel, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: usage() }, { effort: claudeEffort })
    }
}
function recordToolUse(id, command) {
    if (AGENT === 'codex') {
        record({ timestamp: now(), type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: command }), call_id: id } })
    } else {
        claudeEntry('assistant', { role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: 'Create a probe file' } }], stop_reason: 'tool_use', usage: usage() }, { effort: claudeEffort })
    }
}
function recordToolResult(id, output, isError) {
    if (AGENT === 'codex') {
        record({ timestamp: now(), type: 'response_item', payload: { type: 'function_call_output', call_id: id, output } })
    } else {
        claudeEntry('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output, is_error: isError }] })
    }
}

function rule() {
    return '─'.repeat(cols() - 2)
}
/** the input box's top rule: `──── name ─` for a renamed session (Claude Code 2.1.318) */
function topRule() {
    if (!NAME) return rule()
    return '─'.repeat(Math.max(3, cols() - 2 - NAME.length - 3)) + ` ${NAME} ─`
}
/** a long line wrapped at the terminal's width, as the real CLIs draw their dialogs (not cut) */
function wrapped(text, indent) {
    // the pane's real width: cols() keeps 40 at least, and a 390-wide window has fewer
    const width = Math.max(10, (process.stdout.columns || 100) - 2 - indent.length)
    const lines = []
    let line = ''
    for (const word of text.split(' ')) {
        if (line && line.length + 1 + word.length > width) {
            lines.push(indent + line)
            line = word
        } else line = line ? `${line} ${word}` : word
    }
    lines.push(indent + line)
    return lines
}
function dashes() {
    return '╌'.repeat(cols() - 2)
}

function menuLines() {
    if (!menu) return []
    const lines = []
    if (menu.kind === 'permission') {
        lines.push(rule(), ' Bash command', ' Create a probe file', dashes(), ' touch /tmp/chat-mock-probe', dashes(), ' Do you want to proceed?')
        menu.options.forEach((option, index) => lines.push(`${index === menu.selected ? ' ❯' : '  '} ${index + 1}. ${option.label}`))
        lines.push('', ' Esc to cancel · Tab to amend')
    } else if (menu.kind === 'question') {
        lines.push(rule(), ' ☐ 색 선택 ', '', MENU_WORDS[0], '')
        menu.options.forEach((option, index) => {
            if (option.chat) lines.push(rule())
            const label = option.custom && menu.customText ? menu.customText : option.label
            lines.push(`${index === menu.selected ? '❯' : ' '} ${index + 1}. ${label}`)
            if (option.description) lines.push(`     ${option.description}`)
        })
        lines.push('', 'Enter to select · ↑/↓ to navigate · Esc to cancel')
    } else if (menu.kind === 'form') {
        const tabs = `←  ${menu.step > 0 ? '☒' : '☐'} Color  ${menu.step > 1 || menu.ticks.some(Boolean) ? '☒' : '☐'} Fruits  ✔ Submit  →`
        const at = (row) => (row === menu.selected ? '❯' : ' ')
        lines.push(rule(), tabs, '')
        if (menu.step === 0) {
            lines.push('Which color?', '')
            FORM_COLORS.forEach((color, index) => lines.push(`${at(index)} ${index + 1}. ${color}`, `     ${color}`))
            lines.push(`${at(2)} 3. ${menu.customText || 'Type something.'}`, rule(), `${at(3)} 4. Chat about this`, '')
            lines.push('Enter to select · Tab/Arrow keys to navigate · Esc to cancel')
        } else if (menu.step === 1) {
            lines.push('Which fruits?', '')
            const box = (index) => `[${menu.ticks[index] ? '✔' : ' '}]`
            FORM_FRUITS.forEach((fruit, index) => lines.push(`${at(index)} ${index + 1}. ${box(index)} ${fruit}`, `         ${fruit}`))
            lines.push(`${at(3)} 4. ${box(3)} ${menu.customText || 'Type something'}`, `${at(4)}    Submit`, rule(), `${at(5)} 5. Chat about this`, '')
            lines.push('Enter to select · Tab/Arrow keys to navigate · Esc to cancel')
        } else {
            lines.push('Review your answers', '', ' ● Which color?', `   → ${menu.color}`, ' ● Which fruits?', `   → ${formFruits().join(', ') || '(none)'}`, '')
            lines.push('Ready to submit your answers?', '', `${at(0)} 1. Submit answers`, `${at(1)} 2. Cancel`)
        }
    } else if (menu.kind === 'form4' && menu.r336) {
        lines.push(...form2Lines())
    } else if (menu.kind === 'form4') {
        lines.push(...form4Lines())
    } else if (menu.kind === 'plan-approval') {
        lines.push(rule(), ' Ready to code?', '', " Here is Claude's plan:", dashes(), ' Plan: add a greeting', '', ' 1. Write hello.txt', ' 2. Read it back', dashes(), '', rule())
        lines.push(...wrapped('Claude has written up a plan and is ready to execute. Would you like to proceed?', ' '), '')
        menu.options.forEach((option, index) => {
            const label = option.custom && menu.customText ? menu.customText : option.label
            lines.push(`${index === menu.selected ? ' ❯' : '  '} ${index + 1}. ${label}`)
            if (option.custom) lines.push(...wrapped('shift+tab to approve with this feedback', '      '))
        })
        lines.push('', ...wrapped('ctrl+g to edit in Vim · ~/.claude/plans/mock-plan.md', ' '))
    } else if (menu.kind === 'codex-approve') {
        lines.push('', ...wrapped('Would you like to run the following command?', '  '), '', '  Environment: local', '')
        lines.push(...wrapped('Reason: Allow creating hello.txt in the current directory?', '  '), '', '  $ touch hello.txt', '')
        menu.options.forEach((option, index) => {
            const [first, ...rest] = wrapped(option.label, '     ')
            lines.push(`${index === menu.selected ? '›' : ' '} ${index + 1}. ${first.trimStart()}`, ...rest)
        })
        lines.push('', ...wrapped('Press enter to confirm or esc to cancel', '  '))
    } else if (menu.kind === 'mcp-elicit') {
        lines.push(rule(), '  MCP server “mock-db” requests your input', '', '  This drops the demo table.', '  It may permanently remove data.', '  Run it on project abcdefghijklmnopqrst?', '')
        lines.push(`  ${menu.selected === 0 ? '❯' : ' '} Accept  ${menu.selected === 1 ? '❯' : ' '} Decline`, '', '  Esc to cancel · ↑/↓ to navigate')
    } else if (menu.kind === 'codex-ask') {
        const question = ASK_QUESTIONS[menu.step]
        lines.push('', `  Question ${menu.step + 1}/${ASK_QUESTIONS.length} (${ASK_QUESTIONS.length - menu.step} unanswered)`, `  ${question.text}`)
        question.options.forEach(([label, description], index) => lines.push(`  ${index === menu.selected ? '›' : ' '} ${index + 1}. ${label.padEnd(19)}${description}`))
        const last = menu.step === ASK_QUESTIONS.length - 1
        if (menu.notes !== null) lines.push(`  › ${menu.notes || 'Add notes'}`, '', `  tab or esc to clear notes | enter to submit ${last ? 'all' : 'answer'}`)
        else lines.push('', `  tab to add notes | enter to submit ${last ? 'all' : 'answer'} | ←/→ to navigate questions | esc to interrupt`)
    } else if (menu.kind === 'codex-limit') {
        lines.push('  Approaching rate limits', '  Switch to gpt-6-luna for lower credit usage?')
        const notes = ['Fast and affordable model for easier tasks.', '', 'Hide future rate limit reminders about switching models']
        menu.options.forEach((option, index) => lines.push(`${index === menu.selected ? '›' : ' '} ${index + 1}. ${option.label.padEnd(39)}${notes[index]}`))
        lines.push('  enter select · esc back')
    } else if (menu.kind === 'codex-trust') {
        lines.push('Do you trust the contents of this directory?')
        menu.options.forEach((option, index) => lines.push(`${index === menu.selected ? '›' : ' '} ${index + 1}. ${option.label}`))
        lines.push('Press enter to continue')
    }
    return lines
}

function boxLines() {
    if (menu) return menuLines()
    if (panel) return [rule(), ` ${panel}`, '', ' (mock panel — only the terminal shows it)', '', ' Esc to close']
    const glyph = FRAMES[spinner % FRAMES.length]
    const seconds = Math.floor((Date.now() - workStartedAt) / 1000)
    const status = !busy
        ? []
        : SPINNER_318 && AGENT !== 'codex'
          ? [`${glyph === '∗' ? '✶' : glyph} Galloping… (${seconds}s · ↓ ${12 * (spinner + 1)} tokens)`]
          : [`${glyph} Working… (${AGENT === 'codex' ? 'Esc' : 'esc'} to interrupt)`]
    if (AGENT === 'codex') return [...status, `› ${input || '\x1b[2mAsk Codex to do anything\x1b[22m'}`, '  ? for shortcuts']
    const typed = WRAP_BOX && input ? boxRows(input).map((row, at) => `${at === 0 ? '❯' : ' '} ${row.text}`) : [`❯ ${input || suggestionRow()}`]
    return [...status, topRule(), ...typed, rule(), ...(MODE_ROW === 'none' ? [] : [`  ${MODE_ROW}`])]
}

/**
 * --wrap-box: the box's rows — each of the prompt's lines word-wrapped to the width after «❯ », the space it broke at
 * dropped (as 2.1.332 draws it). `start`: where the row begins in `input`, for Ctrl+U.
 */
function boxRows(text) {
    const width = cols() - 2
    const rows = []
    let offset = 0
    for (const line of text.split('\n')) {
        let rest = line
        let at = offset
        while (rest.length > width) {
            const cut = rest.lastIndexOf(' ', width)
            const end = cut > 0 ? cut : width
            rows.push({ text: rest.slice(0, end), start: at })
            const skip = cut > 0 ? end + 1 : end
            rest = rest.slice(skip)
            at += skip
        }
        rows.push({ text: rest, start: at })
        offset += line.length + 1
    }
    return rows
}

/** Claude Code's suggestion row: the cursor inverse on the first letter, the rest dim — fitted to the width before the escapes go in */
function suggestionRow() {
    if (!suggestion || busy) return ''
    const text = suggestion.slice(0, Math.max(1, cols() - 4))
    return `\x1b[7m${text[0]}\x1b[27m\x1b[2m${text.slice(1)}\x1b[22m`
}

function draw() {
    const bottom = boxLines()
    const room = Math.max(0, rows() - bottom.length - 1)
    const top = history.slice(-room)
    // Home + erase below: redraws in place without pushing the screen into scrollback. The suggestion row carries escapes and is fitted already.
    out('\x1b[H\x1b[J' + [...top, ...bottom].map((line) => (line.includes('\x1b[') ? line : line.slice(0, cols()))).join('\r\n'))
    // Codex keeps its cursor in the composer, after what is typed — not on the hint row under it
    const composer = AGENT === 'codex' && !menu && !panel ? bottom.findIndex((line) => line.startsWith('› ')) : -1
    if (composer >= 0) out(`\x1b[${top.length + composer + 1};${Math.min(cols(), 3 + input.length)}H`)
}

function say(line) {
    for (const part of String(line).split('\n')) history.push(part)
}

function endWork() {
    clearInterval(workSpin)
    clearTimeout(workTimer)
    workSpin = null
    workTimer = null
    busy = false
}

function answerTurn(text, answer = null) {
    busy = true
    workStartedAt = Date.now()
    draw()
    workSpin = setInterval(() => {
        spinner++
        draw()
    }, 100)
    workTimer = setTimeout(() => {
        endWork()
        const said = answer ?? arg('--says', null) ?? `Echo: ${text}\n\n| key | value |\n| --- | --- |\n| length | ${text.length} |`
        recordAnswer(said)
        say(`⏺ ${said.split('\n')[0]}`)
        if (text === 'FRUITS') for (const line of codexTableRows(said)) say(line)
        suggestion = nextSuggestion
        nextSuggestion = null
        draw()
        // what was typed during the turn goes next
        if (held.length > 0) setTimeout(() => (submit(held.shift()), draw()), 50)
    }, WORK_MS)
}

function askAfterWork(kind) {
    busy = true
    workStartedAt = Date.now()
    draw()
    workSpin = setInterval(() => {
        spinner++
        draw()
    }, 100)
    workTimer = setTimeout(() => {
        endWork()
        openMenu(kind)
        draw()
    }, WORK_MS)
}

let lastPrompt = ''
function interrupt() {
    endWork()
    held.length = 0
    if (AGENT !== 'codex' && OPTIONS.includes('--restore-on-esc') && !input) input = lastPrompt
    say('  ⎿  Interrupted · What should Claude do instead?')
    say('INTERRUPTED')
    if (AGENT === 'codex') record({ timestamp: now(), type: 'event_msg', payload: { type: 'turn_aborted', reason: 'interrupted' } })
    else if (!OPTIONS.includes('--quiet-stop')) claudeEntry('user', { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] })
    draw()
}

function recordPlan() {
    const todos = [
        { content: 'Read the code', status: 'completed', activeForm: 'Reading the code' },
        { content: 'Write the fix', status: 'in_progress', activeForm: 'Writing the fix' },
        { content: 'Run the tests', status: 'pending', activeForm: 'Running the tests' }
    ]
    if (AGENT === 'codex') {
        record({ timestamp: now(), type: 'response_item', payload: { type: 'function_call', name: 'update_plan', arguments: JSON.stringify({ plan: todos.map((t) => ({ step: t.content, status: t.status })) }), call_id: 'call_plan' } })
        record({ timestamp: now(), type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_plan', output: 'Plan updated' } })
    } else {
        claudeEntry('assistant', { role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id: 'toolu_plan', name: 'TodoWrite', input: { todos } }], stop_reason: 'tool_use', usage: usage() }, { effort: claudeEffort })
        claudeEntry('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_plan', content: 'Todos have been modified successfully.' }] })
    }
}

/**
 * Claude Code 2.1.318's record of a skill sent from the prompt: the echo (message, name, and
 * <command-args> only when there are arguments), then the skill's body as a meta entry.
 */
function recordSkill(name, args) {
    const tail = args ? `\n<command-args>${args}</command-args>` : ''
    claudeEntry('user', { role: 'user', content: `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>${tail}` }, { origin: { kind: 'human' }, turnOrigin: 'human' })
    claudeEntry('user', { role: 'user', content: [{ type: 'text', text: `Base directory for this skill: /masked/.claude/skills/${name}\n\n# ${name}` }] }, { isMeta: true })
}

/** Claude Code's record of a slash command and its answer. */
function recordCommand(name, args, stdout) {
    claudeEntry('user', { role: 'user', content: `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args>${args}</command-args>` })
    claudeEntry('user', { role: 'user', content: `<local-command-stdout>${stdout}</local-command-stdout>` })
}

function openMenu(kind) {
    if (kind === 'permission') {
        menu = {
            kind,
            selected: 0,
            options: [
                { label: 'Yes' },
                { label: 'Yes, and always allow access to /tmp from this project' },
                { label: 'Yes, and switch to auto mode · auto mode handles these prompts for you' },
                { label: 'No' }
            ]
        }
        recordToolUse('toolu_mock_1', 'touch /tmp/chat-mock-probe')
        say('⏺ Bash(touch /tmp/chat-mock-probe)')
        say('  ⎿  Waiting…')
    } else if (kind === 'question') {
        menu = {
            kind,
            selected: 0,
            customText: '',
            options: [
                { label: MENU_WORDS[1], description: MENU_WORDS[2] },
                { label: MENU_WORDS[3], description: MENU_WORDS[4] },
                { label: 'Type something.', custom: true },
                { label: 'Chat about this', chat: true }
            ]
        }
    } else if (kind === 'form') {
        // cursor positions: Q1 rows 0-3 · Q2 rows 0-3, its Submit row 4, "Chat about this" 5 · review 0-1
        menu = { kind, step: 0, selected: 0, customText: '', color: null, ticks: [false, false, false, false] }
    } else if (kind === 'form4') {
        // the agent's own words above the dialog may name the spinner's hint (this app's sessions talk about it):
        // they are conversation, not a turn in progress
        say('⏺ While a turn works the spinner row says (esc to interrupt); here are four questions.')
        // cursor: the three options of each question · review 0-1
        menu = { kind, step: 0, selected: 0, answers: [] }
    } else if (kind === 'form2') {
        menu = { kind: 'form4', r336: true, step: 0, selected: 0, answers: [] }
    } else if (kind === 'plan-approval') {
        menu = {
            kind,
            selected: 0,
            customText: '',
            options: [{ label: 'Yes, and use auto mode' }, { label: 'Yes, manually approve edits' }, { label: 'Tell Claude what to change', custom: true }]
        }
    } else if (kind === 'codex-approve') {
        menu = {
            kind,
            selected: 0,
            options: [
                { label: 'Yes, proceed (y)' },
                { label: "Yes, and don't ask again for commands that start with `touch hello.txt` (p)" },
                { label: 'No, and tell Codex what to do differently (esc)' }
            ]
        }
        say('• Running touch hello.txt')
    } else if (kind === 'mcp-elicit') {
        menu = { kind, selected: 0, options: [{ label: 'Accept' }, { label: 'Decline' }] }
        say('  Calling mock-db… (ctrl+o to expand)')
    } else if (kind === 'codex-limit') {
        menu = { kind, selected: 0, options: [{ label: 'Switch to gpt-6-luna' }, { label: 'Keep current model' }, { label: 'Keep current model (never show again)' }] }
    } else if (kind === 'codex-ask') {
        menu = { kind, step: 0, selected: 0, notes: null, answers: [], options: ASK_QUESTIONS[0].options.map(([label]) => ({ label })) }
    } else {
        menu = { kind: 'codex-trust', selected: 0, options: [{ label: 'Yes, continue' }, { label: 'No, quit' }] }
    }
    draw()
}

const ASK_QUESTIONS = [
    { id: 'color', text: 'Which color?', options: [['Red', 'Choose red.'], ['Blue', 'Choose blue.'], ['None of the above', 'Optionally, add details in notes (tab)']] },
    { id: 'size', text: 'Which size?', options: [['Small', 'Choose small.'], ['Large', 'Choose large.'], ['None of the above', 'Optionally, add details in notes (tab)']] }
]

/** Enter on ASKCX: the highlighted row (with its note) answers this question; the last one sends them all. */
function askEnter() {
    const question = ASK_QUESTIONS[menu.step]
    const label = question.options[menu.selected][0]
    menu.answers.push(`${question.id}=${label}${menu.notes ? ` (note: ${menu.notes})` : ''}`)
    menu.notes = null
    if (menu.step < ASK_QUESTIONS.length - 1) {
        menu.step++
        menu.selected = 0
        return
    }
    const summary = menu.answers.join('; ')
    menu = null
    say(`CHOSE: ask ${summary}`)
    recordAnswer(`You answered: ${summary}.`)
}

const FORM_COLORS = ['Red', 'Blue']
const FORM_FRUITS = ['Apple', 'Banana', 'Cherry']
/** how many rows the cursor walks on each step of FORM */
const formRows = () => (menu.step === 0 ? 4 : menu.step === 1 ? 6 : 2)
const formFruits = () => [...FORM_FRUITS.filter((_, index) => menu.ticks[index]), ...(menu.ticks[3] && menu.customText ? [menu.customText] : [])]

/** Enter on FORM: a pick goes to the next question, a tick toggles, Submit goes to the review, the review submits. */
function formEnter() {
    if (menu.step === 0) {
        if (menu.selected === 3) return say('CHOSE: chat about this')
        menu.color = menu.selected === 2 ? menu.customText || 'Type something' : FORM_COLORS[menu.selected]
        menu.step = 1
        menu.selected = 0
        menu.customText = ''
        return
    }
    if (menu.step === 1) {
        if (menu.selected <= 3) menu.ticks[menu.selected] = !menu.ticks[menu.selected]
        else if (menu.selected === 4) {
            menu.step = 2
            menu.selected = 0
        }
        return
    }
    const summary = `color=${menu.color}; fruits=${formFruits().join(', ')}`
    const submitted = menu.selected === 0
    menu = null
    say(submitted ? `CHOSE: submit ${summary}` : 'CHOSE: cancel')
    if (submitted) recordAnswer(`You answered: ${summary}.`)
}

/** FORM4's questions (neutral words in the reported layout): tab, question rows, options, each option's preview rows */
const FORM4 = [
    {
        tab: '메뉴 자리',
        question: ['0a1b2c3d 메뉴 자리: 「딱 그 부분만 비우기」는 가능합니다. 다만 기본 폭(256px)에서는 표시등(약 70px)·제목·아이콘 5개가', '한 줄에 다 안 들어갑니다. 어떻게 할까요?'],
        options: ['표시등 옆만 비움', '목록 칸만 내림', '지금처럼 전체 띠'],
        preview: (i) => ['┌──────────────────┬──────────────────┐', `│ ● ● ●   ${['  ', '↓ ', '──'][i]}     │ ‹ › proj > item  │`, '├──────────────────┼──────────────────┤', '│ Search…          │ [tab]            │', '└──────────────────┴──────────────────┘', '', `(미리 보기 ${i + 1})`]
    },
    { tab: '줄 모양', question: ['줄 모양은 어느 쪽이 좋을까요?'], options: ['한 줄', '두 줄', '접기'], preview: (i) => [`줄 모양 ${i + 1}`, '──────────', '│ 첫 줄', '│ 둘째 줄'] },
    { tab: '0a1b2c3d', question: ['0a1b2c3d 는 이번에 같이 고칠까요?'], options: ['같이 고침', '다음에', '빼기'], preview: (i) => [`고칠 범위 ${i + 1}`] },
    { tab: '마무리', question: ['마무리는 어떻게 할까요?'], options: ['바로 끝내기', '한 번 더 보기', '보류'], preview: (i) => [`마무리 ${i + 1}`, '└ 기록만 남김'] }
]
const FORM4_BOX_COLUMN = 34
const FORM4_BOX_WIDTH = 55
/** cells a row takes: Hangul and CJK are two wide */
const cells = (text) => [...text].reduce((sum, ch) => sum + (/[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1), 0)
const padCells = (text, width) => text + ' '.repeat(Math.max(0, width - cells(text)))

function form4Lines() {
    const lines = [rule()]
    const tabs = FORM4.map((question, index) => `${index < menu.answers.length ? '☒' : '☐'} ${question.tab}`).join('  ')
    lines.push(`←  ${tabs}  ✔ Submit  →`, '')
    if (menu.step >= FORM4.length) {
        lines.push('Review your answers', '')
        FORM4.forEach((question, index) => lines.push(` ● ${question.question.at(-1)}`, `   → ${menu.answers[index]}`))
        lines.push('', 'Ready to submit your answers?', '', `${menu.selected === 0 ? '❯' : ' '} 1. Submit answers`, `${menu.selected === 1 ? '❯' : ' '} 2. Cancel`)
        return lines
    }
    const question = FORM4[menu.step]
    for (const row of question.question) lines.push(`│ ${row}`)
    lines.push('')
    const left = []
    question.options.forEach((label, index) => {
        left.push(`${index === menu.selected ? '❯' : ' '} ${index + 1}. ${label}`)
        if (index === 0) left.push('    (Recommended)')
    })
    const inner = FORM4_BOX_WIDTH - 4
    const box = [`┌${'─'.repeat(FORM4_BOX_WIDTH - 2)}┐`, ...question.preview(menu.selected).map((row) => `│ ${padCells(row, inner)} │`), `└${'─'.repeat(FORM4_BOX_WIDTH - 2)}┘`]
    for (let row = 0; row < Math.max(left.length, box.length); row++) lines.push((padCells(left[row] ?? '', FORM4_BOX_COLUMN) + (box[row] ?? '')).replace(/\s+$/, ''))
    lines.push('', `${' '.repeat(FORM4_BOX_COLUMN)}Notes: press n to add notes`, '', rule(), '  Chat about this', '')
    lines.push('Enter to select · ↑/↓ to navigate · n to add notes · Tab to switch questions · Esc to cancel')
    return lines
}

/** FORM2's questions: the recorded 2.1.336 screen's shape, neutral words */
const FORM2 = [
    { tab: '이름표 모양', question: '이름표를 어떤 모양으로 만들까요?', options: [['나무 팻말 (Recommended)', '이름과 물 주는 날을 함께 적습니다'], ['종이 꼬리표', '빠르지만 비가 오면 다시 씁니다']] },
    { tab: '붙일 범위', question: '이름표를 어디까지 붙일까요?', options: [['겨울 창가 전체 (Recommended)', '이름을 아는 것만 붙입니다'], ['새 화분만', '다음에 들이는 화분부터'], ['모든 화분', '일이 가장 많습니다']] }
]

function form2Lines() {
    const lines = [rule()]
    const tabs = FORM2.map((question, index) => `${index < menu.answers.length ? '☒' : '☐'} ${question.tab}`).join('  ')
    lines.push(`←  ${tabs}  ✔ Submit  →`, '')
    if (menu.step >= FORM2.length) {
        // 2.1.336: no «Ready to submit your answers?», no key hint under the two options
        lines.push('Review your answers', ' ')
        FORM2.forEach((question, index) => lines.push(` │ ● ${question.question}`, `   → ${menu.answers[index]}`))
        lines.push('  ', `${menu.selected === 0 ? '❯' : ' '} 1. Submit answers`, `${menu.selected === 1 ? '❯' : ' '} 2. Cancel`)
        return lines
    }
    const question = FORM2[menu.step]
    lines.push(`│ ${question.question}`, '')
    question.options.forEach(([label, description], index) => lines.push(`${index === menu.selected ? '❯' : ' '} ${index + 1}. ${label}`, `     ${description}`))
    lines.push(`  ${question.options.length + 1}. Type something.`, rule(), `  ${question.options.length + 2}. Chat about this`, '')
    lines.push('Enter to select · Tab/Arrow keys to navigate · Esc to cancel')
    return lines
}

/** Enter on FORM4: an option answers this tab and goes to the next; on the review, Submit answers or Cancel. */
function form4Enter() {
    const questions = menu.r336 ? FORM2 : FORM4
    if (menu.step < questions.length) {
        const option = questions[menu.step].options[menu.selected]
        menu.answers.push(Array.isArray(option) ? option[0] : option)
        menu.step++
        menu.selected = 0
        return
    }
    const summary = menu.answers.join('; ')
    const submitted = menu.selected === 0
    const name = menu.r336 ? 'submit2' : 'submit4'
    menu = null
    say(submitted ? `CHOSE: ${name} ${summary}` : 'CHOSE: cancel')
    if (submitted) recordAnswer(`You answered: ${summary}.`)
}

function choose() {
    const option = menu.options[menu.selected]
    const label = option.custom ? `custom ${menu.customText}` : option.label
    const kind = menu.kind
    menu = null
    // Codex: its option's words ("Yes, proceed") are what the app reads as a waiting question — print its number
    say(kind === 'codex-approve' ? `CHOSE: option ${label.match(/\((\w+)\)$/)?.[1] ?? label}` : `CHOSE: ${label}`)
    if (kind === 'permission') {
        const denied = label === 'No'
        recordToolResult('toolu_mock_1', denied ? "The user doesn't want to proceed with this tool use." : '', denied)
        recordAnswer(denied ? 'Understood — I did not run it.' : 'Created the probe file.')
    } else if (kind === 'question' || kind === 'plan-approval' || kind === 'codex-approve') {
        recordAnswer(`You picked ${label}.`)
    }
    draw()
}

/** A prompt as Claude Code records it. */
function asRecorded(typed) {
    const paste = [...quotedPastes].find((words) => typed.includes(words))
    return paste === undefined ? typed : typed.replace(paste, () => `\n\n<pasted_content id="d93e">\n${paste}\n</pasted_content id="d93e">\n`)
}

function submit(typed) {
    // a reply thread's first message comes with the app's work-session brief in front (fb-1204 a71d6af7,
    // src/main/threadBrief.ts): recorded and given back on Esc as typed, said once as `BRIEF[n]`, and the rest is
    // the message the mock acts on — `TABLE` sent first in a thread is still the table
    const brief = /^\[Thread\] [^\n]*? other sessions\.(?: |\n)([\s\S]*)$/.exec(typed)
    const text = brief ? brief[1] : typed
    // a new turn: the old suggestion goes
    suggestion = null
    lastPrompt = typed
    submitted++
    if (brief) say(`BRIEF[${submitted}]: received`)
    say(`> ${text}`)
    say(`ANSWER[${submitted}]: ${text.includes('\n') ? `lines=${text.split('\n').length}` : text}`)
    const recorded = asRecorded(typed)
    if (recorded !== typed && text.trim().startsWith('/')) {
        recordUser(recorded)
        answerTurn(text, 'Read as pasted text: no command ran.')
        return
    }
    const model = /^\/model(?:\s+(\S+))?\s*$/.exec(text)
    if (model || text.trim() === '/config') {
        if (model && model[1] && AGENT !== 'codex') {
            const [label, id] = CLAUDE_NAMES[model[1]] ?? [model[1], model[1]]
            claudeModel = id
            recordCommand('model', model[1], `Set model to \`${label}\``)
            say(`  ⎿  Set model to ${label}`)
            say(`MODEL: ${model[1]}`)
        } else {
            panel = model ? 'Select model (mock picker)' : 'Settings (mock /config panel)'
            say(`PANEL: ${text.trim()}`)
        }
        return
    }
    const effort = AGENT !== 'codex' ? /^\/effort\s+(low|medium|high|xhigh|max)\s*$/.exec(text) : null
    if (effort) {
        claudeEffort = effort[1]
        // as 2.1.332: max is kept for the session only, the others are saved as the default
        const kept = effort[1] === 'max' ? '(this session only)' : '(saved as your default for new sessions)'
        recordCommand('effort', effort[1], `Set effort level to ${effort[1]} ${kept}`)
        say(`  ⎿  Set effort level to ${effort[1]} ${kept}`)
        say(`EFFORT: ${effort[1]}`)
        return
    }
    const skill = AGENT !== 'codex' ? /^\/([a-z][\w:-]*)(?:\s+([\s\S]+))?$/.exec(text.trim()) : null
    if (skill) {
        recordSkill(skill[1], skill[2])
        answerTurn(text, `Skill ${skill[1]} ran.`)
        return
    }
    recordUser(recorded)
    if (text === 'ASK') openMenu(AGENT === 'codex' ? 'codex-trust' : 'permission')
    else if (text === 'ASKLATER') askAfterWork(AGENT === 'codex' ? 'codex-trust' : 'permission')
    else if (text === 'QUESTION') openMenu('question')
    else if (text === 'FORM' && AGENT !== 'codex') openMenu('form')
    else if (text === 'FORM4' && AGENT !== 'codex') openMenu('form4')
    else if (text === 'FORM2' && AGENT !== 'codex') openMenu('form2')
    else if (text === 'PLANOK' && AGENT !== 'codex') openMenu('plan-approval')
    else if (text === 'APPROVE' && AGENT === 'codex') openMenu('codex-approve')
    else if (text === 'MCPOK' && AGENT !== 'codex') openMenu('mcp-elicit')
    else if (text === 'ASKCX' && AGENT === 'codex') openMenu('codex-ask')
    else if (text === 'LIMIT' && AGENT === 'codex') {
        const reason = 'You’ve hit your usage limit. Upgrade to Pro (https://example.invalid/pro) or try again at Nov 24th, 2026 11:15 PM.'
        record({ timestamp: now(), type: 'event_msg', payload: { type: 'task_complete', last_agent_message: null, error: { message: reason, codex_error_info: 'usage_limit_exceeded' } } })
        say(`\x1b[31m■ ${reason}\x1b[0m`)
        openMenu('codex-limit')
    }
    else if (text === 'PLAN') {
        recordPlan()
        answerTurn(text, 'Planned three steps.')
    } else if (text === 'TABLE') answerTurn(text, WIDE_TABLE)
    else if (text === 'FRUITS' && AGENT === 'codex') answerTurn(text, FRUIT_TABLE)
    else if (/^SUGGEST(\s|$)/.test(text) && AGENT !== 'codex') {
        nextSuggestion = text.slice('SUGGEST'.length).trim() || null
        answerTurn(text, nextSuggestion ? 'Here is a next step.' : 'Nothing to suggest.')
    } else if (/^LINK [0-9a-f-]{8,}$/.test(text)) {
        const ref = text.slice(5, 13)
        answerTurn(text, `Opened it: \`climanager://session/${ref}\`\n\nOr go to climanager://session/${ref} and look.`)
    }
    else answerTurn(text)
}

/** a report-style table wider than a phone, like the one in fb 2be8b580 (Korean words, long cells) */
const WIDE_TABLE = [
    'Here is the summary.',
    '',
    '| 대상 | 줄 | 화면 변화 | 확인한 것 | 남은 일 |',
    '| --- | --- | --- | --- | --- |',
    '| lightsoft | 11/6 월차 1 (입사 6개월) | 기본부여 5 → 6 | 운영 DB 조회만 했고 실제로 넣지는 않음 | 없음 |',
    '| 박원호 | 바뀐 입사일 2016-02-01 기준으로 다시 계산 | 없음 — 올해 숫자는 기초잔여로 대신함 | 이력에만 쌓임 | 다음 달 확인 |'
].join('\n')

/** the table of the recorded codex-cli 0.166.0 turn (fixtures/prompts/codex-0.166-table-idle.ans) */
const FRUIT_TABLE = ['Here are three fruits.', '', '| Fruit | Color |', '| --- | --- |', '| Apple | Red |', '| Banana | Yellow |', '| Grape | Purple |'].join('\n')

/**
 * A markdown table as codex-cli 0.166.0 draws it (recorded): cells padded one space inside columns two
 * wider than their longest cell, a `━` rule under the header and a dim `─` rule between rows, two apart.
 */
function codexTableRows(markdown) {
    const rows = markdown
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => /^\|.*\|$/.test(line) && !/^\|\s*-/.test(line))
        .map((line) => line.slice(1, -1).split('|').map((cell) => cell.trim()))
    if (rows.length < 2) return []
    const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => (row[i] ?? '').length)) + 2)
    const rule = (ch) => `  \x1b[2m${widths.map((width) => ch.repeat(width)).join('  ')}\x1b[22m`
    const cells = (row) => `  ${row.map((cell, i) => ` ${cell}`.padEnd(widths[i])).join('  ')}`
    return [cells(rows[0]), rule('━'), ...rows.slice(1).flatMap((row, i) => (i === 0 ? [cells(row)] : [rule('─'), cells(row)]))]
}

let escape = ''
let escapeTimer = null
function handleKey(key) {
    if (menu && menu.kind === 'mcp-elicit') {
        // two choices on one row: ↑ and ↓ both go round them (measured on 2.1.319)
        if (key === '\x1b[A' || key === '\x1b[B') menu.selected = 1 - menu.selected
        else if (key === '\r' || key === '\x1b') {
            const action = key === '\x1b' ? 'cancel' : menu.selected === 0 ? 'accept' : 'decline'
            menu = null
            say(`CHOSE: ${action}`)
            recordAnswer(`The server got ${action}.`)
        }
        return draw()
    }
    if (menu && menu.kind === 'codex-ask') {
        const custom = menu.selected === ASK_QUESTIONS[menu.step].options.length - 1
        if (menu.notes !== null) {
            if (key === '\r') askEnter()
            else if (key === '\t' || key === '\x1b') menu.notes = null
            else if (key === '\x7f') menu.notes = menu.notes.slice(0, -1)
            else if (key >= ' ') menu.notes += key
        } else if (key === '\x1b[A') menu.selected = Math.max(0, menu.selected - 1)
        else if (key === '\x1b[B') menu.selected = Math.min(ASK_QUESTIONS[menu.step].options.length - 1, menu.selected + 1)
        else if (key === '\t' && custom) menu.notes = ''
        else if (key === '\r') askEnter()
        return draw()
    }
    if (menu) {
        const rowCount = menu.kind === 'form' ? formRows() : menu.kind === 'form4' && menu.r336 ? (menu.step < FORM2.length ? FORM2[menu.step].options.length : 2) : menu.kind === 'form4' ? (menu.step < FORM4.length ? 3 : 2) : menu.options.length
        // the typed-answer row of FORM: Q1 row 2, Q2 row 3 (typing ticks it)
        const formCustom = menu.kind === 'form' && (menu.step === 0 ? menu.selected === 2 : menu.step === 1 && menu.selected === 3)
        if (key === '\x1b[A') menu.selected = Math.max(0, menu.selected - 1)
        else if (key === '\x1b[B') menu.selected = Math.min(rowCount - 1, menu.selected + 1)
        else if (key === '\x1b' && (menu.kind === 'codex-approve' || menu.kind === 'codex-limit')) {
            menu = null
            say('CHOSE: esc')
        } else if (key === '\r' && menu.kind === 'form') formEnter()
        else if (key === '\r' && menu.kind === 'form4') form4Enter()
        else if (key === '\r') return choose()
        else if (formCustom && key >= ' ') {
            menu.customText += key
            if (menu.step === 1) menu.ticks[3] = true
        } else if ((menu.kind === 'question' || menu.kind === 'plan-approval') && menu.options[menu.selected].custom) {
            if (key === '\x7f') menu.customText = menu.customText.slice(0, -1)
            else if (key >= ' ') menu.customText += key
        }
        return draw()
    }
    if (panel) {
        if (key === '\x1b') {
            panel = null
            say('PANEL CLOSED')
        }
        return draw()
    }
    if (key === '\x1b') {
        if (busy) interrupt()
        return draw()
    }
    if (key === '\r') {
        if (input.length === 0) return draw()
        if (enterDrops > 0) {
            enterDrops--
            return draw()
        }
        // an Enter lost while the box holds a paste (--lose-enters): the message stays in the box
        if (enterLosses > 0 && PASTE_TOKEN.test(input)) {
            PASTE_TOKEN.lastIndex = 0
            enterLosses--
            return draw()
        }
        PASTE_TOKEN.lastIndex = 0
        const text = input.replace(PASTE_TOKEN, (token) => pastes.get(token) ?? token)
        input = ''
        if (busy) {
            held.push(text)
            say(`HELD: ${text}`)
            return draw()
        }
        submit(text)
        if (giveBacks > 0) {
            giveBacks--
            const n = submitted
            setTimeout(() => {
                if (busy) endWork()
                say(`GAVE BACK[${n}]: ${text}`)
                if (!input) input = text
                draw()
            }, GIVE_BACK_MS)
        }
        return draw()
    }
    // Tab in the empty box takes the suggestion, as Claude Code does
    if (key === '\t' && input === '' && suggestion && !busy) input = suggestion
    else if (key === '\x7f') input = input.slice(0, -1)
    else if (key === '\x15') input = WRAP_BOX ? input.slice(0, boxRows(input).at(-1).start) : ''
    else if (key === '\x03') process.exit(0)
    else if (key >= ' ') input += key
    draw()
}

function feed(chunk) {
    let data = chunk
    while (data.length > 0) {
        if (inPaste) {
            const end = data.indexOf(PASTE_END)
            if (end < 0) {
                pasteBuffer += data
                return
            }
            pasteBuffer += data.slice(0, end)
            data = data.slice(end + PASTE_END.length)
            inPaste = false
            if (AGENT !== 'codex' && (pasteBuffer.split(/\r\n|\r|\n/).length > PASTE_PLAIN_LINES || pasteBuffer.length > PASTE_FOLD_CHARS)) quotedPastes.add(pasteBuffer)
            if (PASTE_PLACEHOLDER && (pasteBuffer.includes('\n') || pasteBuffer.includes('\r') || pasteBuffer.length > PASTE_FOLD_CHARS)) {
                const token = `[Pasted text #${pastes.size + 1} +${pasteBuffer.split(/\r\n|\r|\n/).length - 1} lines]`
                pastes.set(token, pasteBuffer)
                input += token
            } else input += pasteBuffer
            pasteBuffer = ''
            draw()
            continue
        }
        if (data.startsWith(PASTE_START)) {
            inPaste = true
            data = data.slice(PASTE_START.length)
            continue
        }
        if (escape || data[0] === '\x1b') {
            escape += data[0]
            data = data.slice(1)
            clearTimeout(escapeTimer)
            if (/^\x1b\[[0-9;]*[A-Za-z~]$/.test(escape) || (escape.length === 2 && escape[1] !== '[')) {
                const key = escape
                escape = ''
                handleKey(key)
            } else if (escape === '\x1b' && data.length === 0) {
                // a lone Esc: nothing follows it within a moment
                escapeTimer = setTimeout(() => {
                    if (escape === '\x1b') {
                        escape = ''
                        handleKey('\x1b')
                    }
                }, 40)
            }
            continue
        }
        handleKey(data[0])
        data = data.slice(1)
    }
}

/** --start-delay-ms N: the program is up but takes N ms before its terminal leaves line mode and its screen is drawn — an agent being restored */
const startDelayAt = OPTIONS.indexOf('--start-delay-ms')
const START_DELAY_MS = startDelayAt >= 0 ? Number(OPTIONS[startDelayAt + 1]) : 0
function start() {
    given.input.setRawMode?.(true)
    given.input.setEncoding('utf8')
    // Bracketed paste, as Claude Code and Codex ask for it.
    out('\x1b[?2004h')
    say(AGENT === 'codex' ? '>_ OpenAI Codex (mock)' : ' ▐▛███▜▌   Claude Code (mock)')
    if (OPTIONS.includes('--show-args')) say(`ARGS: ${START_ARGS.join(' ') || '(none)'}`)
    say('')
    draw()
    given.input.on('data', feed)
    process.stdout.on('resize', draw)
    if (given.prompt) submit(given.prompt)
}
if (START_DELAY_MS > 0) {
    // T507 needs the agent to own the terminal, before it has drawn even one row.
    const signal = process.env.CHAT_MOCK_STARTING_FILE
    if (signal) fs.writeFileSync(signal, String(process.pid), { flag: 'wx' })
    setTimeout(start, START_DELAY_MS)
} else start()
