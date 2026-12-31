import type { AgentRetry } from '../shared/conversation'

/**
 * Reading text off a terminal screen. Pure functions over rows of text, kept
 * apart from TerminalMirror so they can be tested without a pty.
 */

/**
 * A full-width rule: Claude Code's input box edges, and the top edge of its
 * dialogs. Matched on the trimmed row. Heavy (━) too, and from 8 cells: a pane
 * narrower than 20 columns still draws a box (ovis server/dialogs/shared.ts
 * SOLID_RULE_RE, MIT).
 */
export const INPUT_BOX_RULE = /^[─━]{8,}$/

/**
 * A labelled rule over an input box: Claude's named session after `/rename`
 * (`──── my-session ─`), and OmO's own box while it works
 * (`── • Running eval (7s • esc to interrupt) ───`). Only the box readers take
 * it; a dialog's top edge stays INPUT_BOX_RULE. (ovis server/claude-input.ts
 * BOX_LABELED_RULE_RE, MIT — our port had left it out, and every Chat send to a
 * named session read the answer above the box as typed text.)
 */
const BOX_LABELED_RULE = /^─{2,}\s+[^─\s].*─$/

/**
 * A turn in progress. Codex (and Claude Code up to 2.1.31x) print "esc to interrupt" on the spinner row.
 * Claude Code 2.1.318 dropped that hint: its spinner row is only a glyph, a verb with an ellipsis and a
 * bracket that opens with the elapsed time or a hook it waits on — `✳ Galloping… (8s · ↓ 527 tokens)`,
 * `✻ Deciphering… (running UserPromptSubmit hooks… 0/2 · 0s)` (recorded 2026-11-05, 4359b4ee). A
 * settled turn's row has no ellipsis (`✻ Cogitated for 11s`), so it never matches.
 */
const ESC_TO_INTERRUPT = /esc to interrupt/i
/**
 * Codex's question (request_user_input, 0.166) names Esc in its own hint — `tab to add notes | enter to submit
 * answer | … | esc to interrupt` — while it waits on the person, not working (chat-gap-r3-1109, captured).
 */
const CODEX_ASK_HINT = /tab to add notes|enter to submit (?:answer|all)/i
const CODEX_PROMPT_NEAR_BOTTOM = 4
const CLAUDE_SPINNER_ROW = /^\s*[·✢✳✶✻✽*]\s+[^\s()…][^()…]*…\s*\((?:\d|running\b)/
/**
 * OpenCode's row under its input box while a turn runs: its progress bar (`⬝■■■■■■⬝`), then `esc interrupt` —
 * `esc again to interrupt` after one Esc — and, while a request is retried, the reason between the two
 * (`⬝⬝⬝⬝ Free usage exceeded … [retrying in 10h 58m attempt #1]   esc interrupt`). Idle, the row is its
 * folder and key hints. OpenCode 1.18.15 and 2.4.3 both draw this footer under the composer (recorded).
 * The v2 footer can also show a background shell count, e.g. `↓ 1 shell`.
 * No «to» in `esc interrupt`, so ESC_TO_INTERRUPT misses it. Only as the screen's last row: the same bar quoted
 * in an answer (another agent's, or OpenCode's own scrollback) is no work.
 */
const OPENCODE_BUSY_ROW = /^\s*[■⬝]{4,}\s.*\besc (?:again to )?interrupt\b/

/** A screen row that says the agent is working on a turn (see above). */
export function isBusyRow(row: string): boolean {
    return (ESC_TO_INTERRUPT.test(row) && !CODEX_ASK_HINT.test(row)) || CLAUDE_SPINNER_ROW.test(row)
}

/** OpenCode's busy row, the screen's last non-blank row (see OPENCODE_BUSY_ROW); undefined when not busy. */
function opencodeBusyRow(rows: readonly string[]): string | undefined {
    const last = [...rows].reverse().find((row) => row.trim() !== '')
    return last !== undefined && OPENCODE_BUSY_ROW.test(last) ? last : undefined
}

/** OpenCode's busy row says `esc again to interrupt`: one Esc was taken, the next interrupts. */
export function opencodeAwaitsSecondEsc(rows: readonly string[]): boolean {
    return /\besc again to interrupt\b/.test(opencodeBusyRow(rows) ?? '')
}

/**
 * Antigravity CLI's footer under its input box while a turn runs, and under its dialogs: `esc to cancel`,
 * lowercase, at the row's start (agy 1.5.16, recorded 2026-11-25; herdr manifests/antigravity.toml,
 * Apache-2.0). Idle, it reads `? for shortcuts`. Claude's dialog hints say «Esc to cancel» capitalised
 * and mid-row, so they never match. Case-sensitive on purpose.
 */
const AGY_CANCEL_FOOTER = /^esc to cancel(?:\s{2,}|$)/
/**
 * agy's footer while a message the person sent mid-turn waits in its queue: `Press up to edit queued messages`
 * in place of `esc to cancel`, the turn still running under its spinner (agy 1.5.29, recorded 2026-12-12).
 */
const AGY_QUEUED_FOOTER = /^Press up to edit queued messages(?:\s{2,}|$)/
/** agy's spinner row above its input box: a braille glyph and a word (`⡿  Generating...`, `⡿  Running command...`). */
const AGY_SPINNER_ROW = /^\s*[⠁-⣿]\s+\S/

/** The row is agy's `esc to cancel` footer. */
export function isAgyCancelFooter(row: string): boolean {
    return AGY_CANCEL_FOOTER.test(row.trimStart())
}

function isAgyTurnFooter(row: string): boolean {
    return isAgyCancelFooter(row) || AGY_QUEUED_FOOTER.test(row.trimStart())
}

/**
 * The screen shows a turn in progress: a busy row (above), or agy's spinner over its `esc to cancel`
 * footer (or its queued-message footer). agy keeps that footer under its dialogs too, but a dialog draws
 * no spinner — both are required, so a shell with a braille progress bar (npm) never reads as an agent at work.
 */
export function screenShowsBusy(rows: readonly string[]): boolean {
    const box = promptBox(rows)
    if (box?.first.startsWith('❯')) return claudeBoxShowsBusy(rows, box)
    const codex = codexComposer(rows, box)
    if (codex) return codexComposerShowsBusy(rows, codex)
    if (rows.some(isBusyRow) || opencodeBusyRow(rows) !== undefined) return true
    const shown = rows.filter((row) => row.trim() !== '')
    const last = shown.at(-1)
    return last !== undefined && isAgyTurnFooter(last) && shown.some((row) => AGY_SPINNER_ROW.test(row))
}

/**
 * What Claude Code's seasonal snow falls as (2.1.356, `/snow`): braille dots, `*` and its own spinner's `✻`, moved every
 * 160 ms over the blank cells of the screen for as long as nobody types.
 */
const SNOW_GLYPHS = /[\u2800-\u28ff*✻]/g
/** A flake in a row's first cell; the glyph of a status row has one space and a word after it. */
const SNOW_AT_ROW_START = /^(?:[\u2800-\u28ff]|[*✻](?=\s{2}|\s*$))/

/** The row Claude Code draws its spinner on: a glyph at the row's start (the mock agents draw `∗`). */
const CLAUDE_STATUS_ROW = /^[·✢✳✶✻✽∗*]\s/

function claudeBoxShowsBusy(rows: readonly string[], box: { top: number; bottom: number }): boolean {
    if (isBusyRow(rows[box.top]) || rows.slice(box.bottom + 1).some(isBusyRow)) return true
    for (let row = box.top - 1; row >= 0; row--) {
        const text = rows[row]
        if (text.trim() === '' || /^\s/.test(text) || SNOW_AT_ROW_START.test(text)) continue
        return CLAUDE_STATUS_ROW.test(text) && isBusyRow(text)
    }
    return false
}

/**
 * Codex's status row over its composer: `• Working (6s • esc to interrupt)`, then ` · 1 background terminal running · …`
 * while a command runs (0.178, recorded 2026-12-17). A narrow pane cuts the row with `…`: after the bracket at 34
 * columns, inside it at 30 (recorded) — the hint is then gone from the row. The mock agents draw
 * `✻ Working… (Esc to interrupt)`. Between it and the composer Codex may list queued messages under
 * `• Queued follow-up inputs`. An answer quoting the words has them mid-sentence, not as this whole row.
 */
const CODEX_STATUS_ROW = /^[•◦·✢✳✶✻✽∗*]\s+\S.*\((?:[^()]*esc to interrupt\)(?:…|\s+·\s.*)?|\d+[hms][^()]*…)\s*$/i
const CODEX_QUEUED_HEADER = /^•\s+Queued follow-up inputs\s*$/
const CODEX_PROMPT_ROW = /^›(?!\s*\d+\.\s)/

function codexComposer(rows: readonly string[], box: { top: number; bottom: number; first: string } | null): { top: number; bottom: number } | null {
    if (box) return box.first.startsWith('›') ? box : null
    for (let row = rows.length - 1; row >= 0; row--) {
        if (CODEX_PROMPT_ROW.test(rows[row])) return { top: row, bottom: row }
    }
    return null
}

function codexComposerShowsBusy(rows: readonly string[], composer: { top: number; bottom: number }): boolean {
    if (rows.slice(composer.bottom + 1).some(isBusyRow)) return true
    return codexStatusRowAbove(rows, composer.top) >= 0
}

function codexStatusRowAbove(rows: readonly string[], top: number): number {
    for (let row = top - 1; row >= 0; row--) {
        const text = rows[row]
        if (text.trim() === '' || /^\s/.test(text) || CODEX_QUEUED_HEADER.test(text)) continue
        return CODEX_STATUS_ROW.test(text) ? row : -1
    }
    return -1
}

export function codexWorkingRow(rows: readonly string[]): number {
    const box = promptBox(rows)
    if (box) return CODEX_PROMPT_ROW.test(box.first) ? codexStatusRowAbove(rows, box.top) : -1
    const composer = codexComposer(rows, null)
    if (!composer || rows.slice(composer.top).filter(row => row.trim() !== '').length > CODEX_PROMPT_NEAR_BOTTOM) return -1
    return codexStatusRowAbove(rows, composer.top)
}

/** One edge of an agent's input box. `trimmed` is a row with its edges' blanks removed. */
export function isInputBoxRule(trimmed: string): boolean {
    return INPUT_BOX_RULE.test(trimmed) || BOX_LABELED_RULE.test(trimmed)
}

/** agy's row for a command it runs in the background: `● [15:53:48] sleep 70 … running` (1.6.5, recorded). */
const AGY_TASK_ROW = /^\s+\S \[\d\d:\d\d:\d\d\] /

/**
 * The bottom and top rule of the input box, looked for from the last row up. agy lists its background commands between
 * the box and one more rule: that rule is not the box's. The box's own edge starts at the first column; a rule pasted
 * into a draft is indented. With the box's top edge out of view, the last two rules are returned as they are.
 */
export function inputBoxRules(rows: readonly string[]): number[] {
    const rules: number[] = []
    let underTasks: number | undefined
    for (let row = rows.length - 1; row >= 0 && rules.length < 2; row--) {
        if (!isInputBoxRule(rows[row].trim())) continue
        const pasted = /^\s/.test(rows[row])
        if (underTasks !== undefined && pasted) continue
        if (rules.length === 1 && underTasks === undefined && row + 1 < rules[0] && !pasted
            && rows.slice(row + 1, rules[0]).every((line) => AGY_TASK_ROW.test(line))) underTasks = rules.pop()
        rules.push(row)
    }
    return underTasks !== undefined && rules.length === 1 ? [underTasks, ...rules] : rules
}

/** agy lists a background command it still runs under its input box. */
export function listsAgyTasks(rows: readonly string[]): boolean {
    const last = rows.findLastIndex((row) => isInputBoxRule(row.trim()))
    return last > 0 && AGY_TASK_ROW.test(rows[last - 1])
}

/** Codex counts the commands it left running in the row over its input (0.178, recorded): `  1 background terminal running · /ps to view · /stop to close`. */
const CODEX_TASK_ROW = /^\s+[1-9]\d* background terminals? running\s+·\s+\//

export function listsCodexTasks(rows: readonly string[]): boolean {
    const composer = codexComposer(rows, promptBox(rows))
    if (!composer || rows.slice(composer.bottom + 1).some((row) => /^\S/.test(row))) return false
    return CODEX_TASK_ROW.test(rows.slice(0, composer.top).findLast((row) => !/^\s*(⚠|$)/.test(row)) ?? '')
}

/**
 * The last two rules with a prompt row (`❯` Claude · `>` agy · `›` Codex) between them, any further rows indented
 * (a wrapped draft). agy's echoed prompt sits under a rule too, but what follows it is the turn, not indented.
 */
function promptBox(rows: readonly string[], prompt = /^\s*[❯>›]/): { top: number; bottom: number; first: string } | null {
    const rules = inputBoxRules(rows)
    if (rules.length < 2) return null
    const [bottom, top] = rules
    const [first, ...rest] = rows.slice(top + 1, bottom).filter((row) => row.trim() !== '')
    if (first === undefined || !prompt.test(first) || rest.some((row) => !/^\s/.test(row))) return null
    return { top, bottom, first: first.trimStart() }
}

/**
 * Claude Code's spinner row while it retries a request (2.1.351, recorded 2026-12-17 against an unreachable API):
 * `✻ Can't reach the API server — check your internet or DNS (ENOTFOUND) · retrying in 18s · attempt 6/10`.
 */
const CLAUDE_RETRY_ROW = /^\s*[·✢✳✶✻✽*]\s+(.+?)\s+·\s+retrying in [^·]*·\s+attempt (\d+)\/(\d+)\s*$/
/**
 * Codex's status row while it reconnects (0.177.3, recorded the same day): `• Reconnecting... waiting for network
 * (6s • esc to interrupt)`, the reason on the rows under it (`  └ Connection failed: error sending request`).
 */
const CODEX_RECONNECT_ROW = /^\s*[•◦]\s+Reconnecting\.\.\.\s*(?:(\d+)\/(\d+))?(.*)$/
const CODEX_DETAIL_ROW = /^\s+└\s+(.+?)\s*$/
/** How many rows a wrapped retry row or reason may take in a narrow pane (Claude 2.1.351 at 70 columns: two). */
const RETRY_WRAP_ROWS = 4

/** A row an agent wrapped from the one above: indented (its spinner and status rows start at the edge), not a `└` row. */
function continuesAbove(row: string): boolean {
    return /^\s+\S/.test(row) && !CODEX_DETAIL_ROW.test(row)
}

function opencodeRetry(rows: readonly string[]): AgentRetry | null {
    const visible = rows.filter(row => row.trim() !== '')
    let index = visible.length - 2
    if (!/^\s*╹▀{8,}\s*$/.test(visible[index] ?? '')) return null
    const model = visible[--index]?.trim().replace(/^┃\s*/, '')
    while (index >= 0 && /^\s*┃/.test(visible[index])) index--
    const step = visible[index]?.trim()
    if (!step?.includes(' · ') || !model?.startsWith(step)) return null
    const retry = /^\s*⚠\s+Retrying in [^·]+·\s+attempt (\d+)\s+·\s+(.+?)\s*$/.exec(visible[index - 1] ?? '')
    return retry ? { attempt: Number(retry[1]), reason: retry[2] } : null
}

/**
 * The agent retries its API request: read only from the rows right above its input box, where the spinner sits — the
 * same words quoted in an answer further up are no retry. A narrow pane wraps the row (Claude 2.1.351 at 70 columns
 * puts `· retrying in 15s · attempt 6/10` on an indented second row), so a few indented rows are read as one. The
 * caller asks only while the screen shows a turn at work. The countdown is left out: it changes every second, and a
 * reader would announce each one.
 */
export function screenRetry(rows: readonly string[]): AgentRetry | null {
    if (opencodeBusyRow(rows)) return opencodeRetry(rows)
    const box = promptBox(rows)
    if (!box) return null
    let row = box.top - 1
    while (row >= 0 && rows[row].trim() === '') row--
    const joinedFrom = (first: number, last: number): string => rows.slice(first, last + 1).map((text, at) => (at === 0 ? text.trimEnd() : text.trim())).join(' ')
    let first = row
    while (first > 0 && row - first < RETRY_WRAP_ROWS - 1 && continuesAbove(rows[first])) first--
    const claude = CLAUDE_RETRY_ROW.exec(joinedFrom(first, row))
    if (claude) return { reason: claude[1].trim(), attempt: Number(claude[2]), of: Number(claude[3]) }
    const details: string[] = []
    let end = row
    while (end >= 0 && details.length < RETRY_WRAP_ROWS) {
        let start = end
        while (start > 0 && end - start < RETRY_WRAP_ROWS - 1 && continuesAbove(rows[start])) start--
        const detail = CODEX_DETAIL_ROW.exec(joinedFrom(start, end))
        if (!detail) break
        details.unshift(detail[1])
        end = start - 1
    }
    const codex = CODEX_RECONNECT_ROW.exec(rows[end] ?? '')
    if (!codex) return null
    const said = codex[3].replace(/\([^()]*\)\s*$/, '').trim()
    const reason = details[0] ?? (said || 'Reconnecting')
    return { reason, ...(codex[1] ? { attempt: Number(codex[1]), of: Number(codex[2]) } : {}) }
}

/**
 * The screen down to the agent's input box, or all of it when it shows none (a dialog's rule is no box). What
 * changes under the box is no redraw of the turn: Claude's background-agent panel ticks its timer there every
 * second, and so does its title — the Chat's queue would wait for quiet that never comes (2.1.345, recorded
 * 2026-12-12).
 */
export function rowsThroughInputBox(rows: readonly string[]): readonly string[] {
    const box = promptBox(rows)
    return box ? rows.slice(0, box.bottom + 1) : rows
}

export function screenShowsInputBox(rows: readonly string[]): boolean {
    return promptBox(rows) !== null
}

/** Codex 0.166 waits on a `›` row at the screen's left edge, near the bottom; a menu's highlight is `› 1.` there too. */
export function screenShowsCodexPrompt(rows: readonly string[]): boolean {
    const near = rows.filter((row) => row.trim() !== '').slice(-CODEX_PROMPT_NEAR_BOTTOM)
    return near.some((row) => row.startsWith('› ') && !/^›\s*\d+\./.test(row))
}

/**
 * The screen ends in Claude Code's input box (`❯` between its last two rules) with no turn in progress:
 * the agent waits for the next prompt. A dialog replaces the box, so a question never reads as this.
 */
export function screenShowsIdleInputBox(rows: readonly string[]): boolean {
    return promptBox(rows)?.first.startsWith('❯') === true && !screenShowsBusy(rows)
}

/**
 * The rows to compare when asking whether the screen changed: without the snow while Claude's idle input box is on
 * screen, as they are otherwise — in a shell or a running turn the same glyphs are a progress bar or a spinner.
 */
export function rowsWithoutSnow(rows: readonly string[]): readonly string[] {
    return screenShowsIdleInputBox(rows) ? rows.map((row) => row.replace(SNOW_GLYPHS, ' ').trimEnd()) : rows
}

/** Claude's idle input box with no sent prompt (`❯ …`) above it: nothing was asked on this screen yet. */
export function screenShowsUnusedInputBox(rows: readonly string[]): boolean {
    return screenShowsIdleInputBox(rows) && !rows.slice(0, promptBox(rows)?.top).some((row) => row.startsWith('❯'))
}

/** Claude Code's mode row under its input box: `⏵⏵ bypass permissions on (shift+tab to cycle)`, `⏸ plan mode on`. */
const MODE_ROW = /^\s*(?:⏵⏵|⏸)\s*(.+?)\s+on\b/u
const MODE_WORDS: Record<string, string> = { 'bypass permissions': 'bypass', 'plan mode': 'plan', 'auto mode': 'auto' }

/**
 * The mode the screen shows, in the chat's short words, or null when it shows none. Only under the
 * last input box rule: the same words in the conversation above are words, not the mode.
 */
export function screenAgentMode(rows: string[]): string | null {
    let start = -1
    for (let row = rows.length - 1; row >= 0; row--) {
        if (isInputBoxRule(rows[row].trim())) {
            start = row
            break
        }
    }
    if (start < 0) return null
    for (const row of rows.slice(start + 1)) {
        const words = MODE_ROW.exec(row)?.[1]?.toLowerCase()
        if (words) return MODE_WORDS[words] ?? words
    }
    return null
}

/** `· 1 shell`, `· 3 shells`, `← 1 agent`, `2 agents` on Claude's rows under its input box (2.1.319–2.1.322, captured). */
const BACKGROUND_SHELLS = /(?:^|[·\s])(\d+)\s+shells?\b/
const BACKGROUND_AGENTS = /(?:^|[·←\s])(\d+)\s+(?:background\s+)?agents?\b/

/**
 * Background shells and agents the screen counts, or null when it counts none. Only under the last input
 * box rule, like the mode: «1 shell» in the conversation above is words (fb-1110 a0ba98c4).
 */
export function screenBackground(rows: string[]): { shells: number; agents: number } | null {
    let start = -1
    for (let row = rows.length - 1; row >= 0; row--) {
        if (isInputBoxRule(rows[row].trim())) {
            start = row
            break
        }
    }
    if (start < 0) return null
    let shells = 0
    let agents = 0
    for (const row of rows.slice(start + 1)) {
        shells = Math.max(shells, Number(BACKGROUND_SHELLS.exec(row)?.[1] ?? 0))
        agents = Math.max(agents, Number(BACKGROUND_AGENTS.exec(row)?.[1] ?? 0))
    }
    return shells > 0 || agents > 0 ? { shells, agents } : null
}

/**
 * Claude Code's row over its input box while its turn rests and its subagents run (2.1.345, 2.1.358, recorded). At 40
 * columns it wraps before its last word. A pane of 14 rows or fewer leaves the subagents out of the panel below.
 */
const WAITING_FOR_AGENTS = /^✻ Waiting for [1-9]\d* background agents? to finish$/
/**
 * A running subagent in the panel under the box: its row ends in the time it has run. One that was stopped
 * (`stopped · 12s`) and a resting teammate (`idle`) stay listed (2.1.358, recorded).
 */
const RUNNING_AGENT_ROW = /^. ◯ \S.* {2,}\d+[smhd](?: \d+[smhd])*(?: · ↓ \S+ tokens)?$/
/** What Claude Code sets at the right edge between its last row and the box: `◐ medium · /effort`, a key hint. */
const RIGHT_EDGE_HINT = /^ {8,}\S/
const CLAUDE_BOX_PROMPT = /^[❯!]/

/** Claude Code's turn is over and subagents it started still run in the background. A killed one leaves the same screen. */
export function screenShowsRunningAgents(rows: readonly string[]): boolean {
    const box = promptBox(rows, CLAUDE_BOX_PROMPT)
    if (!box) return false
    const clear = rows.map((row) => (row.slice(0, 1) + row.slice(1).replace(SNOW_GLYPHS, ' ')).replace(SNOW_AT_ROW_START, ' ').trimEnd())
    if (clear.slice(box.bottom + 1).some((row) => RUNNING_AGENT_ROW.test(row))) return true
    const above = clear.slice(0, box.top).filter((row) => row !== '' && !RIGHT_EDGE_HINT.test(row))
    const [last = '', before = ''] = above.slice(-2).reverse()
    return WAITING_FOR_AGENTS.test(last) || WAITING_FOR_AGENTS.test(`${before} ${last.slice(1).trimStart()}`)
}

/** Long enough for a sentence; the dialog truncates further to fit. */
const MAX_LAST_LINE_LENGTH = 200

/** A row with nothing to read: blank, or only box drawing, rules and spinner glyphs. */
const NOTHING_TO_READ = /^[\s─-╿▀-▟·•…⎿⏺❯>|]*$/

/** Where an agent's input box starts (its top rule), or -1 when the screen has none. */
function inputBoxTop(rows: string[]): number {
    const rules = inputBoxRules(rows)
    return rules.length === 2 ? rules[1] : -1
}

/**
 * The last row worth reading, for a one-line summary of what a session is
 * doing. Above an agent's input box when it draws one: the box and the hints
 * under it look the same on every screen. '' when nothing qualifies.
 */
export function lastMeaningfulLine(rows: string[]): string {
    const top = inputBoxTop(rows)
    const end = top >= 0 ? top : rows.length

    for (let row = end - 1; row >= 0; row--) {
        const text = rows[row].replace(/\s+/g, ' ').trim()
        if (NOTHING_TO_READ.test(text)) continue
        return text.length > MAX_LAST_LINE_LENGTH ? `${text.slice(0, MAX_LAST_LINE_LENGTH - 1)}…` : text
    }
    return ''
}

/** Claude Code's summary after a turn: `※ recap: …`, wrapped onto indented rows. */
const RECAP_START = /^※\s*recap:\s*/
const RECAP_HINT = /\s*\(disable recaps in \/config\)\s*$/
const MAX_RECAP_LENGTH = 400

/**
 * The last `※ recap:` on the screen as one sentence, without its
 * "(disable recaps in /config)" hint; '' when there is none.
 */
export function recapOf(rows: string[]): string {
    for (let start = rows.length - 1; start >= 0; start--) {
        if (!RECAP_START.test(rows[start].trim())) continue
        const parts = [rows[start].trim().replace(RECAP_START, '')]
        // Claude Code wraps the recap itself, indenting the rows that continue it.
        for (let row = start + 1; row < rows.length && /^\s+\S/.test(rows[row]); row++) {
            if (isInputBoxRule(rows[row].trim())) break
            parts.push(rows[row].trim())
        }
        const text = parts.join(' ').replace(/\s+/g, ' ').replace(RECAP_HINT, '').trim()
        return text.length > MAX_RECAP_LENGTH ? `${text.slice(0, MAX_RECAP_LENGTH - 1)}…` : text
    }
    return ''
}

export interface ScreenSummary {
    text: string
    /** `text` is the agent's own recap of the session, not a raw row off the screen. */
    isRecap: boolean
}

/**
 * One line about a session for the Related dialog. With an agent input box on
 * screen the rows above it are the transcript's tail — a timer, half a
 * sentence — so only the agent's recap is worth showing, and nothing when it
 * has none. Without a box (a shell, a question waiting) the last row is it.
 */
export function screenSummary(rows: string[]): ScreenSummary {
    const top = inputBoxTop(rows)
    if (top < 0) return { text: lastMeaningfulLine(rows), isRecap: false }
    const recap = recapOf(rows.slice(0, top))
    return { text: recap, isRecap: recap !== '' }
}
