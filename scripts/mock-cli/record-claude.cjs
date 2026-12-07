#!/usr/bin/env node
/**
 * Records a real CLI TUI session (claude / codex) into a JSONL file.
 *
 * Spawns the CLI in a real pty, drives it with scripted prompts, and records
 * every output chunk with timing so it can be replayed deterministically
 * (see replay.cjs) without spending tokens again.
 *
 * node-pty here is built for Electron's ABI, so run via:
 *   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/mock-cli/record-claude.cjs \
 *     --out scripts/mock-cli/recordings/claude.jsonl
 *
 * Options:
 *   --cmd <cli>        command to record (default: claude)
 *   --out <file>       output JSONL path (default: scripts/mock-cli/recordings/<cmd>-<ts>.jsonl)
 *   --prompt <text>    first prompt (default: cheap short prompt)
 *   --prompt2 <text>   optional second prompt
 *   --cols / --rows    pty size (default 100x30)
 *   --idle <sec>       idle seconds to consider a turn finished (default 6)
 *   --timeout <sec>    hard kill timeout (default 240)
 *   --prompts-file <f> prompts to send in order, separated by a line holding only "---" (replaces --prompt/--prompt2)
 *   --cwd <dir>        working directory (default: $HOME)
 *   --args <text>      extra arguments appended to the command (e.g. "--model sonnet")
 *   --trust            answer Claude's folder trust dialog with Yes (use only on a scratch folder)
 *   --resize-plan <p>  resizes while the answer streams: "ms:COLSxROWS,…" — ms counted from the
 *                      first appearance of --plan-anchor in the output (default "MARK-0")
 *   --focus-away <sec> after the last prompt: focus-out report (ESC [O), this long away, focus-in (ESC [I),
 *                      then 60 s more — Claude asks for focus reports; its recap shows on return
 *   --after-idle <sec> after the last prompt finishes, stay idle this long before exiting
 *                      (to see whether idle compaction / recap repaints arrive)
 *
 * JSONL format: first line = meta, then { t: <ms since start>, b: <base64 chunk> }
 */

const fs = require('fs')
const path = require('path')
const pty = require(path.join(__dirname, '../../node_modules/node-pty'))

const args = process.argv.slice(2)
function opt(name, def) {
    const i = args.indexOf(`--${name}`)
    if (i === -1) return def
    const v = args[i + 1]
    return v === undefined ? true : v
}

const CMD = opt('cmd', 'claude')
const COLS = Number(opt('cols', 100))
const ROWS = Number(opt('rows', 30))
const IDLE_SEC = Number(opt('idle', 6))
const TIMEOUT_SEC = Number(opt('timeout', 240))
const PROMPT = opt('prompt', 'Reply with exactly a numbered list of 5 fruits, one per line. Do not use any tools.')
const PROMPT2 = opt('prompt2', 'Now reply with a numbered list of 3 vegetables. Do not use any tools.')
const CWD = opt('cwd', process.env.HOME)
const EXTRA_ARGS = opt('args', '')
const TRUST = args.includes('--trust')
const RESIZE_PLAN = String(opt('resize-plan', '') || '')
    .split(',').filter(Boolean)
    .map((entry) => {
        const m = /^(\d+):(\d+)x(\d+)$/.exec(entry.trim())
        if (!m) throw new Error(`bad --resize-plan entry: ${entry}`)
        return { at: Number(m[1]), cols: Number(m[2]), rows: Number(m[3]) }
    })
const PLAN_ANCHOR = String(opt('plan-anchor', 'MARK-0'))
const AFTER_IDLE_SEC = Number(opt('after-idle', 0))
const FOCUS_AWAY_SEC = Number(opt('focus-away', 0))
const OUT = opt('out', path.join(__dirname, 'recordings', `${CMD}-${Date.now()}.jsonl`))

fs.mkdirSync(path.dirname(OUT), { recursive: true })
const outStream = fs.createWriteStream(OUT)

const startTime = Date.now()
outStream.write(JSON.stringify({ meta: true, cmd: CMD, args: EXTRA_ARGS, cols: COLS, rows: ROWS, resizePlan: RESIZE_PLAN, startedAt: new Date().toISOString() }) + '\n')
function mark(name, extra = {}) {
    outStream.write(JSON.stringify({ event: 'mark', name, t: Date.now() - startTime, ...extra }) + '\n')
}

console.log(`[record] spawning '${CMD}' (${COLS}x${ROWS}) → ${OUT}`)

// A recorder started from inside another Claude Code session inherits its markers;
// the recorded CLI must start as a plain top-level session.
const childEnv = { ...process.env }
for (const key of Object.keys(childEnv)) {
    if (key === 'CLAUDECODE' || key.startsWith('CLAUDE_CODE_') || key === 'CLIMANAGER_SESSION_ID') delete childEnv[key]
}
const child = pty.spawn(process.env.SHELL || '/bin/zsh', ['-l', '-c', EXTRA_ARGS ? `${CMD} ${EXTRA_ARGS}` : CMD], {
    name: 'xterm-256color',
    cols: COLS,
    rows: ROWS,
    cwd: CWD,
    encoding: 'utf8',
    env: childEnv
})

let totalBytes = 0
let chunkCount = 0
let lastDataTime = Date.now()

let plainTail = ''
let trustAnswered = false
let planStarted = false
const planTimers = []
function startPlan() {
    planStarted = true
    mark('plan-anchor')
    console.log(`[record] anchor seen — ${RESIZE_PLAN.length} planned resizes`)
    for (const step of RESIZE_PLAN) {
        planTimers.push(setTimeout(() => {
            if (finished) return
            outStream.write(JSON.stringify({ event: 'resize', t: Date.now() - startTime, cols: step.cols, rows: step.rows, planned: true }) + '\n')
            child.resize(step.cols, step.rows)
        }, step.at))
    }
}
child.onData((data) => {
    lastDataTime = Date.now()
    totalBytes += Buffer.byteLength(data)
    chunkCount++
    outStream.write(JSON.stringify({ t: Date.now() - startTime, b: Buffer.from(data).toString('base64') }) + '\n')
    plainTail = (plainTail + data.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')).slice(-4000)
    // 2.1.337 places each word with CSI G, so the words arrive without spaces; the
    // dialog's default is "No, exit", so move down to "Yes" before Enter.
    if (TRUST && !trustAnswered && /trust\s*this\s*folder/i.test(plainTail)) {
        trustAnswered = true
        mark('trust-answered')
        setTimeout(() => child.write('\x1b[B'), 800)
        setTimeout(() => child.write('\r'), 1300)
    }
    if (!planStarted && stepIndex >= 0 && RESIZE_PLAN.length && plainTail.includes(PLAN_ANCHOR)) startPlan()
})

// State machine: wait-ready → prompt1 → wait-idle → prompt2 → wait-idle → exit
const steps = []
const PROMPTS_FILE = opt('prompts-file', '')
if (PROMPTS_FILE) {
    fs.readFileSync(PROMPTS_FILE, 'utf8').split(/^---$/m).map((text) => text.trim()).filter(Boolean)
        .forEach((text, index) => steps.push({ desc: `send prompt ${index + 1}`, text }))
} else {
    steps.push({ desc: 'send prompt 1', text: PROMPT })
    if (PROMPT2) steps.push({ desc: 'send prompt 2', text: PROMPT2 })
}
if (args.includes('--resize-test')) {
    // Capture what the CLI emits on SIGWINCH — the repaint pattern is the
    // suspected source of scrollback pollution in the app
    steps.push({ desc: 'resize 100x30 → 84x24', resize: [84, 24] })
    steps.push({ desc: 'resize 84x24 → 110x34', resize: [110, 34] })
    steps.push({ desc: 'resize 110x34 → 100x30', resize: [100, 30] })
}
if (FOCUS_AWAY_SEC > 0) {
    steps.push({ desc: 'focus out', raw: '\x1b[O' })
    steps.push({ desc: `away ${FOCUS_AWAY_SEC}s`, wait: FOCUS_AWAY_SEC })
    steps.push({ desc: 'focus in', raw: '\x1b[I' })
    steps.push({ desc: 'stay idle 60s after return', wait: 60 })
}
if (AFTER_IDLE_SEC > 0) steps.push({ desc: `stay idle ${AFTER_IDLE_SEC}s (compaction / recap watch)`, wait: AFTER_IDLE_SEC })
// Double Ctrl+C exits Claude Code reliably (slash commands open autocomplete menus)
steps.push({ desc: 'exit CLI (double ctrl+c)', raw: '\x03', rawAgain: '\x03' })

let stepIndex = -1 // -1 = waiting for initial ready
let finished = false
let waitUntil = 0

function typeSlowly(text, done) {
    // Type in small bursts to look like a human and avoid paste-mode handling
    let i = 0
    const iv = setInterval(() => {
        child.write(text.slice(i, i + 8))
        i += 8
        if (i >= text.length) {
            clearInterval(iv)
            done()
        }
    }, 30)
}

function runStep(step, onDone) {
    mark('step', { desc: step.desc })
    if (step.wait) {
        waitUntil = Date.now() + step.wait * 1000
        onDone()
        return
    }
    if (step.resize) {
        const [cols, rows] = step.resize
        outStream.write(JSON.stringify({ event: 'resize', t: Date.now() - startTime, cols, rows }) + '\n')
        child.resize(cols, rows)
        onDone()
        return
    }
    if (step.raw) {
        child.write(step.raw)
        if (step.rawAgain) {
            setTimeout(() => { child.write(step.rawAgain); onDone() }, 300)
        } else {
            onDone()
        }
        return
    }
    typeSlowly(step.text, () => {
        // Enter must arrive as a distinct keypress after a pause — if it rides
        // in the same burst as the text, the CLI treats it as a pasted newline
        // and the prompt never submits.
        setTimeout(() => {
            child.write('\r')
            // Second Enter after a beat: if the first one was swallowed as a
            // pasted newline, this one submits. On empty input it is a no-op.
            setTimeout(() => { child.write('\r'); onDone() }, 1200)
        }, 600)
    })
}

const ticker = setInterval(() => {
    const idleMs = Date.now() - lastDataTime
    const elapsed = (Date.now() - startTime) / 1000

    if (elapsed > TIMEOUT_SEC) {
        console.log('[record] hard timeout, killing')
        finish(1)
        return
    }

    // Initial ready: CLI splash settled (idle 3s and we got some output)
    const requiredIdle = stepIndex === -1 ? 3000 : IDLE_SEC * 1000
    if (Date.now() < waitUntil) return
    if (chunkCount > 0 && idleMs >= requiredIdle) {
        stepIndex++
        if (stepIndex >= steps.length) {
            // Exit already requested but pty did not die — force finish
            console.log('[record] CLI did not exit after final step, forcing finish')
            finish(0)
            return
        }
        const step = steps[stepIndex]
        console.log(`[record] ${step.desc} (t=${elapsed.toFixed(1)}s, chunks=${chunkCount})`)
        lastDataTime = Date.now() // reset idle clock while typing
        runStep(step, () => { lastDataTime = Date.now() })
    }
}, 500)

function finish(code) {
    if (finished) return
    finished = true
    clearInterval(ticker)
    try { child.kill() } catch { /* already dead */ }
    outStream.end(() => {
        console.log(`[record] saved: ${OUT}`)
        console.log(`[record] chunks=${chunkCount} bytes=${totalBytes} duration=${((Date.now() - startTime) / 1000).toFixed(1)}s`)
        process.exit(code)
    })
}

child.onExit(({ exitCode }) => {
    console.log(`[record] CLI exited with code ${exitCode}`)
    finish(0)
})
