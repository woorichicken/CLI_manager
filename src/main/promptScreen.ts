import { createHash } from 'crypto'
import type { ConversationAgent, PromptAnswer, PromptKind, PromptMenu, PromptOption, PromptStep } from '../shared/conversation'
import { cutText } from '../shared/cutText'
import { isPartOf } from './planFile'
import { INPUT_BOX_RULE, isBusyRow, inputBoxRules } from './screenLines'

/**
 * Reading an agent's question menu off its screen, for the Chat view's card.
 * Pure functions over rows of text (no pty), so they are tested on copies of
 * real screens. The one place in the app that reads a menu's options — the
 * desktop card and a phone page answer through it.
 *
 * Checked against real Claude Code 2.1.312 screens (permission prompt and
 * AskUserQuestion, fb-1029b evidence) and the folder-trust dialog the startup
 * watcher already answers (unnumbered options). Ideas from ovis
 * `server/dialogs/claude.ts` and `server/prompt.ts` (MIT): arrows from the
 * highlighted option then Enter, "Type something." takes the user's words, and
 * the menu must still be on screen, unchanged, right before keys are sent.
 *
 * Round chat-gap-1109 added, each from copies of real screens (fixtures/prompts,
 * Claude Code 2.1.319 · codex-cli 0.166.0, the keys pressed while capturing them):
 * Claude's question tabs as steps, its multiple choice (Enter ticks a row, Enter on
 * the Next/Submit row goes on), its review of the answers ("Ready to submit your
 * answers?" — no key hint under it) and its plan approval; Codex's command and edit
 * approvals ("No … (esc)" is Esc, ovis `server/dialogs/codex.ts`). Codex's folder
 * trust stays display only — the startup watcher answers it.
 */

// A turn in progress (`isBusyRow`): a real question replaces the spinner (checked on 2.1.312).

/** The footers and phrases of a menu waiting on the user. */
const MENU_MARKERS = [
    /Enter to confirm/i,
    /Enter to select/i,
    /Esc to cancel/i,
    /trust this folder/i,
    /Do you trust the contents of this directory/i,
    /Press enter to continue/i,
    /Do you want to (proceed|make|create|allow|run)/i,
    /Would you like to (run|make|apply|proceed)/i,
    /Ready to submit your answers\?/i,
    // Codex's request_user_input (0.166): its hint row
    /tab to add notes/i,
    // the plan approval's first words: a narrow pane wraps "Would you like to proceed?" apart
    /written up a plan/i
]

/** Footer rows: hints about keys, not part of the question. */
const FOOTER = /(Enter to (confirm|select)|Esc to cancel|to navigate|Tab to amend|Press enter to continue|tab to add notes)/i

/** How many non-blank rows at the bottom a menu can take. */
const MENU_REGION_LINES = 30

/** "❯ 1. Yes", "› 2. No", "  3. Type something." */
const NUMBERED_OPTION = /^([❯›>])?\s*(\d{1,2})\.\s+(.+?)\s*$/

/** Rules and dashed separators a dialog draws between its parts. */
const SEPARATOR = /^[─━╌┄┈-]{6,}$/

const BOX_BORDER = /[│┃╭╮╰╯┌┐└┘]/g

/** Checkbox marks of a multiple-choice question. */
const CHECKBOX = /^(\[[ x✔✓]\]|[☐☑☒◯◉●○])\s/i

/** «Type something.» (up to 2.1.336), «Type something else» (2.1.348) */
const CUSTOM_OPTION = /^Type something(?: else)?\.?$/i

/** Claude's question tabs over the question: `←  ☐ Color  ☒ Fruits  ✔ Submit  →` (cut off by a narrow pane: no →) */
const TAB_BAR = /^←\s+[☐☒☑✔]/

/**
 * Claude Code 2.1.348's question tabs (fb-1216 4611b9d2, recorded 2026-12-16): a title «Ask», the questions, «Submit» —
 * no arrows, no tick boxes; an answered question carries a ✔ after its name, the current one is drawn inverted only.
 */
const TAB_BAR_ASK = /^Ask\s{2,}\S.*\s{2,}Submit$/
/** a narrow pane wraps that bar (2.1.351, recorded at 60 and 44 columns): «Ask» and the first tabs, more tabs under, «Submit» last */
const TAB_BAR_ASK_START = /^Ask\s{2,}\S/
const TAB_BAR_ASK_END = /(?:^|\s{2,})Submit$/
const TAB_BAR_ASK_WRAP_ROWS = 4
/** 2.1.348's review lists each answer as «Header:  answer» under that bar */
const ASK_REVIEW_ANSWER = /^(.+?):\s{2,}(.+)$/
const isTabBar = (line: string): boolean => TAB_BAR.test(line) || TAB_BAR_ASK.test(line)
/** 2.1.348's header over one question: «Ask · 색깔» */
const ASK_HEADER = /^Ask · \S/

/** One question's header over it: ` ☐ Color ` (2.1.312, 2.1.322) — several questions draw TAB_BAR instead */
const QUESTION_HEADER = /^[☐☒☑✔]\s+\S/

/**
 * An AskUserQuestion whose options carry a `preview` (2.1.322): the options on the left, the highlighted
 * one's preview in a box to their right, its top edge on an option's row (fb-1110 4f10a0fc, captured).
 * Descriptions are not drawn in this layout: a row indented under an option is its label wrapped.
 */
const PREVIEW_BOX_TOP = /^\s*[❯›>]?\s*\d{1,2}\.\s+\S.*?\s{2,}┌─{6,}┐\s*$/
const PREVIEW_BOX_BOTTOM = /└─{6,}┘\s*$/
/** where the right column starts on a row inside the box: its edge after two blanks, or at the row's start */
const PREVIEW_EDGE = /\s{2,}[│┌└]|^\s*[│┌└]/
/**
 * the notes hint under the box («Notes: press n to add notes»), drawn in the right column — beside an option's
 * row when the preview is shorter than the options (f7bff999)
 */
const PREVIEW_NOTES = /\s{2,}Notes:|^\s*Notes:/
/** the most preview rows a card carries (the terminal shows the whole box) */
const PREVIEW_MAX_LINES = 40

/** A multiple choice's tick box at the start of its label: `[ ] Apple`, `[✔] Apple` (2.1.319) */
const CHECKBOX_LABEL = /^\[([ xX✔✓])\]\s+(.+)$/

/** The unnumbered row a multiple choice draws under its typed answer, the cursor on it or not */
const SUBMIT_ROW = /^([❯›>])?\s*(Next|Submit)$/

const REVIEW_QUESTION = /^Ready to submit your answers\?$/i
/**
 * The review's heading. Claude Code up to 2.1.31x asked «Ready to submit your answers?» under the answers; 2.1.335
 * and 2.1.336 draw only this heading over them, then «1. Submit answers · 2. Cancel» and no key hint (recorded
 * 2026-12-04, 4a695796 — the Chat had no card there, and the two answers were never submitted from it).
 */
const REVIEW_HEADING = /^Review your answers$/i
/** how many lines under the heading may come before its first answer (a warning line, a note) */
const REVIEW_ANSWER_WITHIN = 4
const REVIEW_HEADING_ROW = /^\s*Review your answers\s*$/im
const REVIEW_SUBMIT_ROW = /^\s*(?:[❯›>]\s*)?1\.\s+Submit answers\s*$/m
const REVIEW_OPTIONS = ['Submit answers', 'Cancel']
/** the most answers a review card lists (one line each) */
const REVIEW_MAX_LINES = 12

/**
 * Claude's plan approval (ExitPlanMode). 2.1.319 asks «Claude has written up a plan and is ready to execute. Would you
 * like to proceed?»; 2.1.351 on ask only its last sentence, so its typed-feedback row or its key hint names it.
 */
const PLAN_QUESTION = /written up a plan and is ready to execute/i
const PLAN_ASKS = /\bWould you like to proceed\?$/i
const PLAN_ASKED = /\bWould\s+you\s+like\s+to\s+proceed\?\n(?=(?:❯\s*)?1\.\s)/gi
/** right under a dialog's options or in the last rows, however wrapped: its keys, or the plan's file they open */
const DIALOG_KEYS = /\b(?:esc|tab|enter)\b|\bctrl\+|\.md$/i
const DIALOG_KEYS_ROWS = { first: 6, last: 3 }
const PLAN_CUSTOM = /^Tell Claude what to change$/i
/** the most plan lines a card carries — the card scrolls */
const PLAN_MAX_LINES = 400
/** what may stand under a plan's options: its key hint and the plan file */
const PLAN_FOOTER = /^\S+(?: \S+)? to edit\b|Esc to/i
/** 2.1.358 inline: how much of a dialog taller than the pane is above it, drawn between the options and the hint */
const PLAN_MORE_ROWS = /^↑ \d+ more lines?$/
const PLAN_TITLE = /^Ready to code\?$/i
const PLAN_INTRO = /^Here is Claude's plan:?$/i
/** the dashed rules over and under the plan */
const PLAN_EDGE = /^╌{6,}$/
/** the end of the plan file's name in the hint row, which a narrow pane cuts from the left */
const PLAN_FILE_NAME = /(?:…|\/)([^\s/…]+\.md)(?=\s|$)/
/** 2.1.358 fullscreen: the plan scrolls inside the dialog, and an arrow ends the row there is more behind */
const PLAN_SCROLL_ARROW = /\s{2,}[↑↓]\s*$/
/** the key hint of a plan approval (`ctrl+g to edit in Vim · …<name>.md`): other questions offer that key too, but name no file */
const planHintFile = (rows: string[]): string | null => {
    const hintAt = findLast(rows, (row) => /^\S+(?: \S+)? to edit\b/i.test(row.trim()))
    return hintAt < 0 ? null : (PLAN_FILE_NAME.exec(rows.slice(hintAt).map((row) => row.trim()).join(' '))?.[1] ?? null)
}
const PLAN_CUT_NOTE = '… This plan is longer than the screen, and the rest of it could not be checked. Read it and answer it in the terminal.'
const PLAN_LONG_NOTE = '… This plan is longer than this card. Read the rest and answer it in the terminal.'

/** Codex's approval question (its first row — a narrow pane wraps it), the hint that closes it, the key after each option */
const CODEX_APPROVAL = /^Would you like to (run|make|apply)\b/i
/** The first option of the dialogs that question opens, and of no other Codex dialog (0.178). */
const CODEX_PROCEED = /^Yes, proceed\b/i
/** Any line that may open a Codex dialog, of the kinds read here or not. */
const CODEX_ASKS = /^(?:Would you like to|Do you want to)\b/i
/** the most rows a wrapped question takes (40 columns wrap the plan's over three) */
const QUESTION_WRAP_ROWS = 4
/** What Codex draws for the lines of a command it left out (0.178, recorded): `[… 66 lines] ⌃a view all`. */
const CODEX_CUT = /^\[…\s*[\d,.]+ lines?\]/
const CODEX_HINT = /^Press enter to confirm or esc to cancel$/i
const CODEX_KEY_SUFFIX = /\s+\((y|p|a|n|esc)\)$/i
/**
 * Codex's request_user_input (0.166, captured 2026-11-09 with `--enable default_mode_request_user_input`):
 * «Question 1/2 (2 unanswered)», the question, `› 1. Red    Choose red.` rows whose last is «None of the
 * above», and this hint. Measured: ↑/↓ move, Enter submits the highlighted one (the last question: all of
 * them); on «None of the above» Tab opens a notes line, the words go there, Enter submits — recorded as
 * `["None of the above", "user_note: <words>"]`. Esc interrupts the turn: no answer.
 */
const CODEX_ASK_HINT = /tab to add notes.*enter to submit (?:answer|all).*esc to interrupt/i
const CODEX_ASK_PROGRESS = /^Question (\d+)\/(\d+)\b/
const CODEX_ASK_CUSTOM = /^None of the above$/i

/**
 * Codex's offer of a cheaper model near the usage limit (0.171 recorded; the same words in its public source at 0.171,
 * 0.178 and 0.180, `open_rate_limit_switch_prompt`): always these three rows. ↑/↓ move, Enter picks, Esc closes it and
 * changes nothing. The last row names the keys the person has set, so other keys there are another menu to this reader.
 * Its cursor is in the pane's first column; words Codex quotes in an answer are indented.
 */
const CODEX_LIMIT_TITLE = '  Approaching rate limits'
const CODEX_LIMIT_QUESTION = /^Switch to (\S+) for lower credit usage\?$/
const CODEX_LIMIT_KEYS = '  enter select · esc back'
const CODEX_LIMIT_OPTION = /^([› ]) ([1-9])\. (\S.*?)(?:( {2,})(\S.*))?$/
const CODEX_LIMIT_LABEL_COLUMN = 5
const codexLimitLabels = (model: string): string[] => [`Switch to ${model}`, 'Keep current model', 'Keep current model (never show again)']

/**
 * Claude Code's MCP elicitation with no fields (2.1.319, fb 58814f80): «MCP server "x" requests your input»
 * (a narrow pane wraps it), the server's words, `❯ Accept    Decline` on one row. Measured with a test
 * server: Enter sends the highlighted one, ↑/↓ go round the two, Esc cancels.
 */
const MCP_HEADER_START = /^MCP server\b/
const MCP_HEADER_END = /requests your input$/i
const MCP_CHOICE = /^([❯›>])?\s*Accept\s{2,}([❯›>])?\s*Decline$/
/** the most rows between the header and the choice row */
const MCP_PANEL_ROWS = 16

/**
 * Claude Code's approval for a dangerous `rm` in bypass and auto mode: it denies the command itself after two minutes
 * (2.1.281 on; recorded on 2.1.357, 2026-12-23): `⚠ Claude Code will automatically block this request in 1:59, to
 * avoid holding up an unattended session`, over «Do you want to proceed?». A narrow pane wraps it.
 */
const BLOCK_COUNTDOWN = /⚠?\s*Claude\s+Code\s+will\s+automatically\s+block\s+this\s+request\s+in\s+(\d+):(\d\d)(?:,\s+to\s+avoid\s+holding\s+up\s+an\s+unattended\s+session)?/

const QUESTION_MAX = 300
/** AskUserQuestion's own question: the agent wrote it to be read whole, and its end is often the ask */
const ASKED_QUESTION_MAX = 1500
/** a row of a question Claude draws behind a quote bar (2.1.322 on) */
const QUOTE_BAR_ROW = /^\s*[│┃]\s/
const CONTEXT_MAX_LINES = 6
/** An approval's card shows the whole command it asks about — the card scrolls. */
const APPROVAL_MAX_LINES = 60
/**
 * The top edge of Claude's dialog: a rule from the pane's first column. A rule a command prints on a row of its own is
 * indented like the rest of the dialog's words (recorded, 2.1.357), so it is no edge.
 */
const DIALOG_TOP = /^[─━]{8,}\s*$/
/** The same edge in the fullscreen layout, whose dialog is indented under it (2.1.358). */
const FULLSCREEN_DIALOG_TOP = /^▔{8,}\s*$/

function clean(line: string): string {
    return line.replace(BOX_BORDER, ' ').replace(/\s+$/, '')
}

/** With the agent's input box on screen, only the rows under it count (the footer). */
function belowInputBox(screen: string[]): string[] {
    const rules = inputBoxRules(screen)
    if (rules.length < 2) return screen
    const [bottom, top] = rules
    const first = screen.slice(top + 1, bottom).find((line) => line.trim() !== '')
    // An AskUserQuestion draws rules around its options too; a prompt line (❯ without a number) is the input box.
    return first !== undefined && /^[❯>](?!\s*\d+\.\s)/.test(first.trim()) ? screen.slice(bottom + 1) : screen
}

/** A divider row: only rules and box corners. */
const DIVIDER = /^[\s╭╮╰╯├┤┬┴┼─━═╌▔]+$/

interface ConfirmMenu {
    options: PromptOption[]
    question: string
    context: string[]
}

/**
 * Claude Code's unnumbered menus, the folder-trust check on a new folder (2.1.285):
 *
 *   Accessing workspace:
 *   /home/user/project
 *   Quick safety check: Is this a project you created or one you trust? (Like your own code,
 *   …
 *   ❯ No, exit
 *     Yes, I trust this folder
 *   Enter to confirm · Esc to cancel
 *
 * The rows are the lines right above the hint, up to a blank line or a rule, exactly one of
 * them `❯`. A narrow pane wraps a long label onto the next line at the label's own indent, so
 * the indent cannot tell a wrapped label from the next row: words wrap only when the next one
 * no longer fits, so a line under a row continues it when its first word would not have fitted
 * after it. The widest line off the rows stands for the pane's width; a row wider than all of
 * them says nothing of it, and the line under it could be either — 'unsure', no card rather
 * than one that answers a row it does not show.
 * (ovis server/dialogs/claude.ts parseClaudeConfirm, MIT — the whole screen's text used to
 * become options when no row above them ended in "?".)
 */
function readConfirmMenu(lines: string[]): ConfirmMenu | 'unsure' | null {
    let hint = -1
    for (let index = lines.length - 1; index >= 0 && hint < 0; index--) if (/Enter to confirm/i.test(lines[index])) hint = index
    if (hint < 0) return null
    let end = hint - 1
    while (end >= 0 && !lines[end].trim()) end--
    let start = end
    // A line asking ("…?") is the panel's, not a row, even with no blank line under it.
    while (start > 0 && lines[start - 1].trim() && !DIVIDER.test(lines[start - 1]) && !/[?？]\s*$/.test(lines[start - 1])) start--
    if (end < 0) return null
    const width = Math.max(0, ...lines.filter((_, index) => index < start || index > end).map((line) => line.trimEnd().length))
    let unsure = false
    const wrappedFrom = (above: string, line: string): boolean => {
        if (above.trimEnd().length + 1 + (line.split(/\s+/)[0]?.length ?? 0) <= width) return false
        if (above.trimEnd().length > width) unsure = true
        return true
    }
    const rows: { label: string; selected: boolean }[] = []
    for (let index = start; index <= end; index++) {
        const line = lines[index].trim()
        const selected = /^[❯›>]/.test(line)
        const previous = rows[rows.length - 1]
        if (previous && !selected && wrappedFrom(lines[index - 1], line)) {
            previous.label = `${previous.label} ${line}`.replace(/\s+/g, ' ').trim()
            continue
        }
        rows.push({ label: line.replace(/^[❯›>]\s*/, '').trim(), selected })
    }
    if (unsure) return 'unsure'
    if (rows.length < 2 || rows.length > 9 || rows.filter((row) => row.selected).length !== 1) return null
    if (rows.some((row) => !row.label || NUMBERED_OPTION.test(row.label))) return null

    // The panel above the rows: its first line names it, a sentence ending in "?" asks.
    let top = start - 1
    while (top >= 0 && !DIVIDER.test(lines[top]) && start - top <= MENU_REGION_LINES) top--
    const panel = lines.slice(top + 1, start).map((line) => line.trim()).filter(Boolean)
    const prose = panel.join(' ').replace(/\s+/g, ' ')
    const found = /(?:^|[.:!]\s+)([^.:!?]*\?)/.exec(prose)
    const asked = found?.[1]?.trim()
    // What the panel says before its question (its title, the folder): the lines above the one it starts on.
    let askedAt = -1
    if (found && asked) {
        const offset = found.index + found[0].indexOf(asked)
        for (let index = 0, at = 0; index < panel.length && askedAt < 0; index++) {
            at += panel[index].replace(/\s+/g, ' ').length + 1
            if (offset < at) askedAt = index
        }
    }
    const context = (askedAt > 0 ? panel.slice(0, askedAt) : []).slice(0, CONTEXT_MAX_LINES)
    return {
        options: rows.map((row, index) => ({ index, number: null, label: row.label, selected: row.selected })),
        question: asked ?? panel[0]?.replace(/:$/, '') ?? '',
        context
    }
}

/** A rule drawn under a dialog: a full one, or Claude's with the tab title in it ("──── title ─"). */
const TRAILING_RULE = /^[─━╌]{8,}/

/**
 * One part of a key hint between its `·`: a key, "to", what it does ("Esc to cancel",
 * "ctrl+x ctrl+k twice to stop background agents", "ctrl+x r to report unwanted prompt" (2.1.351), "n to add notes"). Text that is no such part
 * ("Password:", another program's words after the hint) means the hint row is not the menu's own.
 */
const HINT_PART = /^(?:press\s+)?(?:enter|esc|escape|tab|space|shift\+tab|ctrl\+\S+(?:\s+(?:ctrl\+\S+|[a-z]))?(?:\s+twice)?|[↑↓←→]+(?:\/[↑↓←→]+)?|tab\/arrow keys|[a-z])\s+to\s+[a-z][a-z +/-]*$/i

/** Claude 2.1.351's plan approval names its plan file in the hint row — cut from the left in a narrow pane (`…-wiggly-russell-of-<id>.md`, recorded), else its path */
const PLAN_FILE_PART = /^(?:…|~?\/)\S*\.md$/

/**
 * Whether the menu's key hint is the last thing drawn (rows are the non-blank rows, top to bottom).
 * The hint is the first footer row under the last option (the last "Enter to confirm" for an
 * unnumbered menu); what follows it may only be the rest of it (a narrow pane wraps it) and rules,
 * and all of it together must read as key hints. No hint found: nothing to tell by, the menu is
 * taken as drawn.
 * (ovis server/prompt.test.ts "is gone once the menu is answered", MIT)
 */
function menuIsLast(rows: string[], lastOptionRow: number, unnumbered: boolean): boolean {
    let hint = -1
    if (unnumbered) {
        for (let row = rows.length - 1; row >= 0 && hint < 0; row--) if (/Enter to confirm/i.test(rows[row])) hint = row
    } else {
        hint = rows.findIndex((line, row) => row > lastOptionRow && FOOTER.test(line))
    }
    if (hint < 0) return true
    const words = [rows[hint], ...rows.slice(hint + 1).filter((line) => !TRAILING_RULE.test(line.trim()))].join(' ').replace(/\s+/g, ' ')
    return words.split('·').map((part) => part.trim()).filter(Boolean).every((part) => HINT_PART.test(part) || PLAN_FILE_PART.test(part))
}

const TRUST_WORDS = /trust this (?:folder|repository)|Do you trust the contents of this directory/i
const PERMISSION_WORDS = /Do you want to|Would you like to|Tab to amend/i

/**
 * What a dialog asks, from its own words: its question, its options and the key hint under them. The rows over the
 * question are the conversation or the command it asks about — another program's words, which name no kind.
 */
function kindOf(dialog: { question: string; hint: string }, options: PromptOption[]): PromptKind {
    if (options.some((option) => option.custom) || /Enter to select/i.test(dialog.hint)) return 'question'
    if (PERMISSION_WORDS.test(dialog.question) || PERMISSION_WORDS.test(dialog.hint)) return 'permission'
    if (TRUST_WORDS.test([dialog.question, ...options.map((option) => option.label)].join('\n'))) return 'trust'
    return 'menu'
}

/**
 * The menu on screen, or null when none is. `screen` is the visible rows,
 * top to bottom (TerminalMirror.screen).
 */
export function readPrompt(screen: string[], agent: ConversationAgent): PromptMenu | null {
    return readDialog(screen, agent)?.menu ?? null
}

/** The menu, and every row over its options as drawn: `menu.question` is one line of them. */
export function readDialog(screen: string[], agent: ConversationAgent): { menu: PromptMenu; over: string } | null {
    if (agent === 'codex') {
        const limit = readCodexLimitMenu(screen)
        if (limit) return limit === 'unsure' ? null : { menu: limit, over: '' }
    }
    // Codex draws no input box of rules and no preview: lines that look like either are its command's
    const below = agent === 'codex' ? screen : belowInputBox(screen)
    // the agent's input box on screen and a spinner over it: a turn runs, whatever dialog words are around
    // (only a screen with no input box — a dialog in its place — reads the turn from the dialog's rows, below)
    if (below !== screen && screen.some(isBusyRow)) return null
    const { rows: drawn, preview, previewLines } = agent === 'codex' ? { rows: below, preview: false, previewLines: [] } : withoutPreview(below)
    const written = drawn.filter((line) => clean(line).trim() !== '')
    // a Codex approval from its question on, however long the command under it
    const codexAsksAt = agent === 'codex' ? findLast(written, (line) => CODEX_APPROVAL.test(clean(line).trim())) : -1
    const kept = written.slice(-Math.max(MENU_REGION_LINES, codexAsksAt >= 0 ? written.length - codexAsksAt : 0))
    const { rows, quoted } = agent === 'claude' ? joinWrappedAskBar(kept.map(clean), kept.map((line) => QUOTE_BAR_ROW.test(line))) : { rows: kept.map(clean), quoted: kept.map((line) => QUOTE_BAR_ROW.test(line)) }
    if (agent === 'claude') {
        const mcp = readMcpConfirm(rows)
        if (mcp) return { menu: mcp, over: '' }
    }
    const text = rows.join('\n')
    // the review from 2.1.335 on has no marker of the others: its heading over a «Submit answers» option (4a695796)
    const marked = MENU_MARKERS.some((marker) => marker.test(text))
    if (!marked && !(REVIEW_HEADING_ROW.test(text) && REVIEW_SUBMIT_ROW.test(text))) return null

    // Numbered options, with the indented rows under each as its description.
    const options: PromptOption[] = []
    let submitRow: PromptMenu['submitRow']
    let firstOptionRow = -1
    let lastOptionRow = -1
    /** the column each option's number is drawn at */
    let numberColumn = -1
    for (let row = 0; row < rows.length; row++) {
        const line = rows[row]
        const trimmed = line.trim()
        // a multiple choice's Next/Submit row: a place the cursor stops, not the last option's description
        const submitMatch = options.some((option) => option.checked !== undefined) ? SUBMIT_ROW.exec(trimmed) : null
        if (submitMatch && row === lastOptionRow + 1) {
            submitRow = { label: submitMatch[2], selected: submitMatch[1] !== undefined, after: options.length - 1 }
            continue
        }
        const match = NUMBERED_OPTION.exec(trimmed)
        const column = match ? line.indexOf(`${match[2]}.`) : -1
        // A numbered line inside an option's description ("Runs these steps:" / "1. Install deps") sits
        // to the right of the options' own numbers: it is the description's, not a list starting again.
        if (match && options.length > 0 && row === lastOptionRow + 1 && column > numberColumn + 1) {
            const last = options[options.length - 1]
            last.description = last.description ? `${last.description} ${trimmed}` : trimmed
            lastOptionRow = row
            continue
        }
        if (match) {
            // A list that starts again (the agent's own numbered answer above the dialog): the last one is the menu.
            // A menu starts at 1, whatever number the row over it had (`0. words` in a command).
            if (options.length > 0 && (Number(match[2]) === 1 || Number(match[2]) <= (options[options.length - 1].number ?? 0))) {
                options.length = 0
                firstOptionRow = -1
                submitRow = undefined
            }
            let label = match[3].trim()
            const box = CHECKBOX_LABEL.exec(label)
            if (box) label = box[2].trim()
            numberColumn = column
            if (firstOptionRow < 0) firstOptionRow = row
            lastOptionRow = row
            options.push({
                index: options.length,
                number: Number(match[2]),
                label,
                selected: match[1] !== undefined,
                ...(CUSTOM_OPTION.test(label) ? { custom: true } : {}),
                ...(box ? { checked: box[1] !== ' ' } : {})
            })
            continue
        }
        if (options.length === 0 || FOOTER.test(trimmed) || SEPARATOR.test(trimmed)) continue
        // A description is indented deeper than its option's number.
        const indent = line.length - line.trimStart().length
        if (row === lastOptionRow + 1 && indent >= 4) {
            const last = options[options.length - 1]
            last.description = last.description ? `${last.description} ${trimmed}` : trimmed
            lastOptionRow = row
        }
    }

    // the preview layout draws no descriptions: what sits under an option is its label, wrapped
    if (preview) {
        for (const option of options) {
            if (option.description) option.label = `${option.label} ${option.description}`
            delete option.description
        }
    }

    // Codex's options have no descriptions: rows under one are its label wrapped by a narrow pane, and the
    // key named at its end ("Yes, proceed (y)", "No, … (esc)") may stand on the last of them.
    // Codex's question: label and description on one row, two spaces or more between them
    const codexQuestion = agent === 'codex' && CODEX_ASK_HINT.test(rows.slice(lastOptionRow + 1).map((line) => line.trim()).join(' '))
    if (codexQuestion) {
        for (const option of options) {
            const [label, ...rest] = option.label.split(/\s{2,}/)
            option.label = label.trim()
            const description = [rest.join(' '), option.description ?? ''].join(' ').replace(/\s+/g, ' ').trim()
            if (description) option.description = description
            else delete option.description
            if (CODEX_ASK_CUSTOM.test(option.label)) option.custom = true
        }
    }
    if (agent === 'codex' && !codexQuestion) {
        for (const option of options) {
            if (option.description) option.label = `${option.label} ${option.description}`
            delete option.description
            const key = CODEX_KEY_SUFFIX.exec(option.label)
            if (!key) continue
            option.label = option.label.slice(0, key.index).trim()
            if (key[1].toLowerCase() === 'esc') option.escape = true
        }
    }

    // Claude's unnumbered menus (the folder-trust check): plain rows over "Enter to confirm".
    let confirm: ConfirmMenu | null = null
    if (options.length === 0 && /Enter to confirm/i.test(text)) {
        const read = readConfirmMenu(belowInputBox(screen).map(clean))
        if (read === 'unsure') return null
        confirm = read
        if (confirm) options.push(...confirm.options)
    }

    const above = firstOptionRow >= 0 ? rows.slice(0, firstOptionRow) : rows
    // Codex's approval asks above the lines it explains ("Reason: …?" under it ends in "?" too);
    // a narrow pane wraps it: it ends on the first row ending in "?"
    const codexFrom = agent === 'codex' && CODEX_PROCEED.test(options[0]?.label ?? '') ? findLast(above, (line) => CODEX_APPROVAL.test(line.trim())) : -1
    // Two such questions on screen: which row opens the dialog is not known, so neither is where its command starts.
    // Or Codex cut the command to fit the pane: the rest is behind its own key.
    const codexUnsure = codexFrom >= 0 && (written.filter((line) => CODEX_ASKS.test(clean(line).trim())).length > 1 || above.slice(codexFrom).some((line) => CODEX_CUT.test(line.trim())))
    let codexAt = -1
    for (let row = codexFrom; row >= 0 && row < above.length && row < codexFrom + QUESTION_WRAP_ROWS && codexAt < 0; row++) {
        if (/\?\s*$/.test(above[row].trim())) codexAt = row
    }
    const plan = agent === 'claude' && !confirm && firstOptionRow > 0 ? readPlan(below, rows.length - firstOptionRow) : null
    const asked = agent === 'claude' && !confirm && !plan && firstOptionRow > 0 ? claudeQuestionRows(above, quoted) : -1
    // the review without its question (2.1.335+): its heading stands for it, the answers are under it
    const foundHeading = !confirm && agent === 'claude' && options.map((option) => option.label).join('\n') === REVIEW_OPTIONS.join('\n') &&
        !above.some((line) => REVIEW_QUESTION.test(line.trim()))
        ? findLast(above, (line) => REVIEW_HEADING.test(line.trim()))
        : -1
    // the heading of the review, not words an answer wrote: an answer (`● question`) close under it — a line or two
    // between may say something (a warning that a question is unanswered), so the first few lines are looked at
    const headingAt = foundHeading >= 0 && above.slice(foundHeading + 1).map((line) => line.replace(/^[\s│]+/, '')).filter((line) => line.trim() !== '')
        .slice(0, REVIEW_ANSWER_WITHIN).some((line) => /^●\s/.test(line))
        ? foundHeading
        : -1
    // marked by the heading alone: that review, Submit answers and Cancel, or nothing
    if (!marked && headingAt < 0) return null
    // 2.1.348's review: no heading and no question — the tab bar over «Header:  answer» lines, then Submit answers · Cancel
    const askBarAt = !confirm && agent === 'claude' && options.map((option) => option.label).join('\n') === REVIEW_OPTIONS.join('\n')
        ? findLast(above, (line) => TAB_BAR_ASK.test(line.trim()))
        : -1
    // a long answer wraps onto the rows under it: the first row under the bar names a question, the rest may continue it
    const askReviewAt = askBarAt >= 0 && askBarAt < above.length - 1 && ASK_REVIEW_ANSWER.test(above[askBarAt + 1].trim()) ? askBarAt : -1
    const questionAt = (() => {
        if (headingAt >= 0) return headingAt
        if (askReviewAt >= 0) return above.length - 1
        if (codexAt >= 0) return codexAt
        if (asked >= 0 || plan) return above.length - 1
        for (let row = above.length - 1; row >= 0; row--) if (/[?？]\s*$/.test(above[row].trim())) return row
        for (let row = above.length - 1; row >= 0; row--) if (MENU_MARKERS.some((marker) => marker.test(above[row]))) return row
        return -1
    })()
    let questionLine = confirm ? confirm.question : questionAt >= 0 ? above[questionAt].trim() : rows.find((line) => MENU_MARKERS.some((m) => m.test(line)))?.trim() ?? ''
    const joined = (from: number): string => above.slice(from, questionAt + 1).map((line) => line.trim()).join(' ')
    /** the question's first row: a narrow pane wraps it over the rows above its last */
    let questionStart = questionAt
    if (asked >= 0) {
        questionLine = joined(asked)
        questionStart = asked
    }
    if (codexAt > codexFrom) {
        questionLine = joined(codexFrom)
        questionStart = codexFrom
    }
    if (plan) {
        questionLine = plan.question
        questionStart = Math.max(0, questionAt - plan.questionRows + 1)
    }
    // the card asks what the old review asked: the heading is a title, not a question
    if (headingAt >= 0 || askReviewAt >= 0) questionLine = 'Ready to submit your answers?'
    const questionMax = asked >= 0 ? ASKED_QUESTION_MAX : QUESTION_MAX
    const question = questionLine.length > questionMax ? `${cutText(questionLine, questionMax - 1)}…` : questionLine
    const review = !confirm && REVIEW_QUESTION.test(questionLine)
    // a plan approval not read as one shows no plan: its answer belongs in the terminal
    const planUnread = agent === 'claude' && !plan && !confirm && asked < 0 && (PLAN_ASKS.test(questionLine) || planHintFile(rows.slice(firstOptionRow + 1)) !== null)
    const steps = readSteps(above, questionAt)

    // The rows between the dialog's top edge (a full rule, or the prompt above it) and the question:
    // the command, the tab title. Dashed rules inside the dialog are skipped, not edges.
    // (from the question's first row: a wrapped question is the question, not context above it)
    let top = questionStart - 1
    while (top >= 0 && !INPUT_BOX_RULE.test(above[top].trim()) && !/^[❯>⏺●⎿]/.test(above[top].trim()) && questionStart - top <= CONTEXT_MAX_LINES * 2) top--
    // No edge found (Codex draws none): the rows above are the agent's output, not the dialog's.
    const edgeFound = top >= 0 && questionStart - top <= CONTEXT_MAX_LINES * 2
    const progress = codexQuestion ? findLast(above, (line) => CODEX_ASK_PROGRESS.test(line.trim())) : -1
    const progressMatch = progress >= 0 ? CODEX_ASK_PROGRESS.exec(above[progress].trim()) : null
    const context = codexQuestion
        ? progressMatch && progressMatch[2] !== '1' ? [`Question ${progressMatch[1]} of ${progressMatch[2]}`] : []
        : confirm
        ? confirm.context
        : review
          ? reviewAnswers(above, headingAt >= 0 || askReviewAt >= 0 ? above.length : questionAt)
          : plan
            ? plan.lines.slice(0, PLAN_MAX_LINES)
            : codexAt >= 0
              ? above.slice(codexAt + 1).map((line) => line.trim()).filter(Boolean)
              : (questionAt > 0 && edgeFound ? above.slice(top + 1, questionStart) : [])
                    .map((line) => line.trim())
                    .filter((line) => line && !SEPARATOR.test(line) && !/^Tip:/i.test(line) && !isTabBar(line))
                    .slice(-CONTEXT_MAX_LINES)
    if (plan) for (const option of options) if (PLAN_CUSTOM.test(option.label)) option.custom = true

    // Claude draws no key hint under its review or its plan: they are open only while nothing else is
    // under their options (an answered one stays above "⏺ User answered …").
    const tail = lastOptionRow >= 0 ? rows.slice(lastOptionRow + 1) : []
    if (review && (options.map((option) => option.label).join('\n') !== REVIEW_OPTIONS.join('\n') || tail.length > 0 && !(FOOTER.test(tail[0]) && menuIsLast(rows, lastOptionRow, false)))) return null
    // (its hint and plan file, wrapped over a few rows by a narrow pane)
    const planTail = tail.filter((line) => !PLAN_MORE_ROWS.test(line.trim()))
    if (plan && planTail.length > 0 && !(planTail.length <= 3 && PLAN_FOOTER.test(planTail[0].trim()))) return null

    // An answered menu stays on screen above what came next ("● Done.", the welcome banner): open only
    // while nothing but its own key hint (wrapped, perhaps) and a rule sits under its hint row.
    if (agent === 'claude' && !menuIsLast(rows, confirm ? -1 : lastOptionRow, confirm !== null)) return null

    // A turn in progress: a real question replaces the spinner (checked on 2.1.312). Only rows from the
    // dialog's top down count — the conversation above it is the agent's words, and they may name the
    // spinner's hint or read like its row («… (esc to interrupt)», «* 정리 중… (2개 남음)»), which hid the
    // card of a dialog waiting on the person (f7bff999).
    const dialogStart = confirm
        ? 0
        : edgeFound
          ? top
          : Math.min(...[questionStart, firstOptionRow, progress].filter((row) => row >= 0), rows.length)
    if (rows.slice(Math.max(0, dialogStart)).some(isBusyRow)) return null

    // a narrow pane wraps the question: its first words may stand on the rows over its last
    const asksOn = questionAt < 0 ? -1 : findLast(above.slice(0, questionAt + 1), (line) => /^(?:Do you want to|Would you like to)\b/i.test(line.trim()))
    const questionWords = asksOn >= 0 && questionAt - asksOn < QUESTION_WRAP_ROWS ? joined(asksOn) : questionLine
    const multi = options.some((option) => option.checked !== undefined || CHECKBOX.test(option.label))
    const kind: PromptKind = review ? 'review' : plan ? 'plan' : confirm && TRUST_WORDS.test(text) ? 'trust' : kindOf({ question: questionWords, hint: tail.map((line) => line.trim()).join(' ') }, options)
    const approval = agent === 'claude' && kind === 'permission' ? readApproval(below) : null
    if (approval) context.splice(0, context.length, ...approval.context)
    const cutDelete = approval?.deletes && !approval.whole
    const highlighted = options.some((option) => option.selected)
    // A multiple choice is answered only in the layout captured: tick boxes and the Next/Submit row under them.
    // a delete whose command the card cannot show whole is answered in the terminal, where it can be read
    const claudeAnswerable = agent === 'claude' && options.length > 0 && !cutDelete && !planUnread && !(plan && !plan.whole) && (multi ? submitRow !== undefined && (highlighted || submitRow.selected) : highlighted)
    // Codex: its command and edit approvals, closed by their own hint and nothing after it (ovis codex.ts:147-166)
    // (the hint alone under the options, wrapped by a narrow pane perhaps)
    const codexAnswerable = agent === 'codex' && kind === 'permission' && codexAt >= 0 && !codexUnsure && highlighted &&
        CODEX_HINT.test(tail.map((line) => line.trim()).join(' '))
    // Codex's question: open while its hint is all that is under its rows; the last row takes typed words
    const codexAsks = codexQuestion && highlighted && options.at(-1)?.custom === true &&
        CODEX_ASK_HINT.test(tail.map((line) => line.trim()).join(' '))
    const answerable = claudeAnswerable || codexAnswerable || codexAsks
    const selected = options.findIndex((option) => option.selected)
    // A hash, not the words: the card goes to a phone with its words masked (maskSnapshot), and a plain
    // JSON signature carried the unmasked command — a key in it — right beside them (ovis dialogs/shared.ts:331).
    // Ticks are left out: the answer names the rows to leave ticked, read again when it is sent.
    const dialog = hashOf([agent, kind, question, approval ? approval.words : plan ? plan.words : context, options.map((option) => approval ? [option.label, option.description ?? ''].join(' ').trim() : option.label)])
    const signature = hashOf([dialog, selected, submitRow?.selected ?? null])
    const shownPreview = preview && previewLines.length > 0 ? { preview: previewLines } : {}
    const over = confirm ? '' : rows.slice(edgeFound ? top + 1 : Math.max(0, dialogStart), firstOptionRow).map((line) => line.trim()).join('\n')
    const menu: PromptMenu = { agent, kind, question, context, options, multi, ...(submitRow ? { submitRow } : {}), ...(steps ? { steps } : {}), ...shownPreview, answerable, ...(cutDelete ? { deleteCommandCut: true } : {}), dialog, signature, ...(plan ? { plan: { whole: plan.whole, rows: plan.rows, first: plan.first, last: plan.last, fileNameEnd: plan.fileNameEnd } } : {}) }
    return { menu, over }
}

/**
 * The card of a plan approval. It takes an answer only when it shows the whole plan. One that is all on screen is what the
 * screen says; of one that is cut off, `file` holds the rest — null when it cannot be read or is not that plan's for sure.
 */
export function withPlanText(menu: PromptMenu, file: string | null): PromptMenu {
    const { plan, ...shown } = menu
    if (!plan) return menu
    const inTerminal = (context: string[], note: string): PromptMenu => ({ ...shown, context: [...context, note], answerable: false })
    if (plan.whole) return plan.rows.length > PLAN_MAX_LINES ? inTerminal(shown.context, PLAN_LONG_NOTE) : shown
    if (file === null || !isPartOf(file, plan)) return inTerminal(shown.context, PLAN_CUT_NOTE)
    const lines = file.split('\n').map((line) => line.trimEnd()).filter(Boolean)
    if (lines.length > PLAN_MAX_LINES) return inTerminal(lines.slice(0, PLAN_MAX_LINES), PLAN_LONG_NOTE)
    const selected = shown.options.findIndex((option) => option.selected)
    const dialog = hashOf([shown.agent, shown.kind, shown.question, shown.options.map((option) => option.label), file])
    return { ...shown, context: lines, answerable: selected >= 0, dialog, signature: hashOf([dialog, selected]) }
}

/** More rows than a dialog, its keys and a status line have below the last option: it is only quoted there, unless its keys still end the screen under long feedback. */
const ROWS_DRAWN_UNDER_A_DIALOG = 12

/** Whether a plan approval is on these rows, at any width and read as one or not: what is typed there answers it. */
export function asksToProceed(rows: string[]): boolean {
    const text = rows.map((row) => clean(row).trim()).filter(Boolean).join('\n')
    return [...text.matchAll(PLAN_ASKED)].some((asked) => {
        const under = text.slice(asked.index + asked[0].length).split('\n')
        const nextBox = under.findIndex((row, at) => /^[─━]{8,}/.test(row) && /^❯/.test(under[at + 1] ?? ''))
        if (nextBox >= 0) under.length = nextBox
        const below = under.slice(findLast(under, (row) => /^(?:❯\s*)?\d+\.\s/.test(row)) + 1)
        if (below.length > ROWS_DRAWN_UNDER_A_DIALOG && !/\besc to cancel$/i.test(below.slice(-DIALOG_KEYS_ROWS.last).join(' '))) return false
        // the same words in an agent's text have no option highlighted, and its next words under them
        return under.some((row) => /^❯\s*\d+\.\s/.test(row)) && (below.length === 0 || [below.slice(0, DIALOG_KEYS_ROWS.first), below.slice(-DIALOG_KEYS_ROWS.last)].some((shown) => DIALOG_KEYS.test(shown.join(' '))))
    })
}

function hashOf(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

interface Approval {
    /** What the card shows: the dialog's rows over the question. */
    context: string[]
    /** Every word of the dialog over its options, its lines as they were before the pane wrapped them, no countdown. */
    words: string
    /** The dialog is all on screen and all in `context`. */
    whole: boolean
    deletes: boolean
}

/** Claude's approval dialog as a whole: the rows between its top edge and its first option. */
function readApproval(screen: string[]): Approval {
    const optionAt = (row: string): string | undefined => NUMBERED_OPTION.exec(clean(row).trim())?.[2]
    const firstOption = findLast(screen, (row) => optionAt(row) === '1')
    const body = firstOption < 0 ? screen : screen.slice(0, firstOption)
    const top = findLast(body, (row) => DIALOG_TOP.test(row))
    const drawn = body.slice(top + 1)
    const rows = drawn.map((row) => clean(row)).filter((row) => row.trim() && !SEPARATOR.test(row.trim()))
    const words = unwrap(drawn)
    const asked = findLast(rows, (row) => /^Do you want to\b/i.test(row.trim()))
    const lines = rows.slice(0, asked < 0 ? rows.length : asked).map((row) => row.trim()).filter((row) => !/^Tip:/i.test(row))
    return {
        context: lines.slice(-APPROVAL_MAX_LINES),
        words: words.replace(BLOCK_COUNTDOWN, ''),
        whole: top >= 0 && lines.length <= APPROVAL_MAX_LINES,
        deletes: BLOCK_COUNTDOWN.test(words) || /\bDangerous rm operation\b/.test(words)
    }
}

/**
 * The rows as lines again. A row whose next word would not have fitted in the pane was wrapped there; any other break
 * is the command's own, and `rm -rf a` over `b` is not `rm -rf a b`. Nothing wraps over a blank row, a rule or into
 * and out of the bar Claude draws beside a command of several lines.
 */
function unwrap(rows: string[]): string {
    // the rules beside the command run the whole pane
    const width = Math.max(0, ...rows.map((row) => row.trimEnd().length))
    const lines: string[] = []
    let above: { length: number; barred: boolean } | null = null
    for (const row of rows) {
        const line = clean(row).trim().replace(/\s+/g, ' ')
        if (!line || SEPARATOR.test(line)) {
            above = null
            continue
        }
        const barred = QUOTE_BAR_ROW.test(row)
        const wrapped = above !== null && above.barred === barred && above.length + 1 + line.split(' ')[0].length >= width
        if (wrapped) lines[lines.length - 1] += ` ${line}`
        else lines.push(line)
        above = { length: row.trimEnd().length, barred }
    }
    return lines.join('\n')
}

export interface TimedApproval {
    /** The same dialog as long as it stays open: its words without the countdown, the highlight and the layout. */
    key: string
    secondsLeft: number
}

/** The approval dialog that blocks itself when its countdown ends, or null when the screen shows none. */
export function readTimedApproval(screen: string[]): TimedApproval | null {
    if (!/automatically/.test(screen.join('\n'))) return null
    // the command it asks about may read like a running turn (`echo "esc to interrupt"`)
    const menu = readPrompt(screen.map((line) => (isBusyRow(line) ? '' : line)), 'claude')
    if (menu?.kind !== 'permission' || !menu.answerable) return null
    const top = findLast(screen, (line) => INPUT_BOX_RULE.test(line.trim()))
    // a resized pane redraws the same dialog with shorter rules, other line breaks and fewer key hints under the options
    const lastOption = findLast(screen, (line) => NUMBERED_OPTION.test(clean(line).trim()))
    const words = screen.slice(top + 1, lastOption + 1).map((line) => clean(line).trim().replace(/^[❯›>]\s*/, ''))
        .filter((line) => line && !SEPARATOR.test(line)).join(' ').replace(/\s+/g, ' ')
    const countdown = BLOCK_COUNTDOWN.exec(words)
    if (!countdown) return null
    return {
        key: createHash('sha256').update(words.replace(BLOCK_COUNTDOWN, '').replace(/\s+/g, '')).digest('hex'),
        secondsLeft: Number(countdown[1]) * 60 + Number(countdown[2])
    }
}

/**
 * An MCP server's Accept / Decline (Q-5), or null. Open only while its key hint is the last thing drawn.
 * Cancel is the dialog's Esc («Esc to cancel»): no row of its own, offered as an option that presses Esc.
 */
function readMcpConfirm(rows: string[]): PromptMenu | null {
    const choiceAt = findLast(rows, (line) => MCP_CHOICE.test(line.trim()))
    if (choiceAt < 0 || !menuIsLast(rows, choiceAt, false) || rows.length - choiceAt > 4) return null
    let headerAt = -1
    for (let row = choiceAt - 1; row >= 0 && choiceAt - row <= MCP_PANEL_ROWS && headerAt < 0; row--) if (MCP_HEADER_START.test(rows[row].trim())) headerAt = row
    if (headerAt < 0) return null
    // a turn in progress under the panel's header (readPrompt: only the dialog's own rows count)
    if (rows.slice(headerAt).some(isBusyRow)) return null
    let headerEnd = headerAt
    while (headerEnd < choiceAt - 1 && headerEnd - headerAt < QUESTION_WRAP_ROWS && !MCP_HEADER_END.test(rows[headerEnd].trim())) headerEnd++
    if (!MCP_HEADER_END.test(rows[headerEnd].trim())) return null
    const header = rows.slice(headerAt, headerEnd + 1).map((line) => line.trim()).join(' ')
    const panel = rows.slice(headerEnd + 1, choiceAt).map((line) => line.trim()).filter((line) => line && !SEPARATOR.test(line))
    const askedAt = findLast(panel, (line) => /[?？]$/.test(line))
    const question = askedAt >= 0 ? panel[askedAt] : header
    const context = [header, ...(askedAt >= 0 ? panel.slice(0, askedAt) : panel)].slice(0, CONTEXT_MAX_LINES)
    const choice = MCP_CHOICE.exec(rows[choiceAt].trim())!
    const options: PromptOption[] = [
        { index: 0, number: null, label: 'Accept', selected: choice[1] !== undefined },
        { index: 1, number: null, label: 'Decline', selected: choice[2] !== undefined },
        { index: 2, number: null, label: 'Cancel', selected: false, escape: true }
    ]
    const selected = options.findIndex((option) => option.selected)
    const dialog = hashOf(['claude', 'mcp', header, panel, options.map((option) => option.label)])
    return {
        agent: 'claude',
        kind: 'permission',
        question: question.length > QUESTION_MAX ? `${cutText(question, QUESTION_MAX - 1)}…` : question,
        context,
        options,
        multi: false,
        answerable: options.filter((option) => option.selected).length === 1,
        dialog,
        signature: hashOf([dialog, selected])
    }
}

/**
 * Codex's usage-limit menu, 'unsure' when it is on screen but not drawn whole as known, null when it is not there.
 * Esc has no row of its own: offered as an option that presses it, like the MCP dialog's.
 */
function readCodexLimitMenu(screen: string[]): PromptMenu | 'unsure' | null {
    const rows = screen.map((line) => line.trimEnd()).filter(Boolean)
    if (rows.at(-1) !== CODEX_LIMIT_KEYS) return null
    const title = rows.lastIndexOf(CODEX_LIMIT_TITLE)
    if (title < 0) return null
    const drawn = rows.slice(title + 1, -1)
    const firstOption = drawn.findIndex((row) => CODEX_LIMIT_OPTION.test(row))
    const question = drawn.slice(0, Math.max(0, firstOption)).map((row) => row.trim()).join(' ')
    const model = CODEX_LIMIT_QUESTION.exec(question)?.[1]
    if (!model) return 'unsure'

    const options: PromptOption[] = []
    let descriptionColumn = -1
    for (const row of drawn.slice(firstOption)) {
        const match = CODEX_LIMIT_OPTION.exec(row)
        if (match) {
            const [, cursor, number, label, gap, description] = match
            if (description) descriptionColumn = CODEX_LIMIT_LABEL_COLUMN + label.length + gap.length
            options.push({ index: options.length, number: Number(number), label, selected: cursor === '›', ...(description ? { description } : {}) })
            continue
        }
        // a row wrapped by the pane goes on in its own column: the description's, or the label's when none is drawn
        const last = options[options.length - 1]
        const column = row.search(/\S/)
        if (last.description && column === descriptionColumn) last.description += ` ${row.trim()}`
        else if (descriptionColumn < 0 && column === CODEX_LIMIT_LABEL_COLUMN) last.label += ` ${row.trim()}`
        else return 'unsure'
    }
    const labels = codexLimitLabels(model)
    const known = options.length === labels.length && options.every((option, index) => option.number === index + 1 && option.label === labels[index])
    if (!known || options.filter((option) => option.selected).length !== 1) return 'unsure'

    const selected = options.findIndex((option) => option.selected)
    options.push({ index: options.length, number: null, label: 'Cancel', selected: false, escape: true })
    const context = [CODEX_LIMIT_TITLE.trim()]
    const dialog = hashOf(['codex', 'limit', context, question, options.map((option) => option.label)])
    return { agent: 'codex', kind: 'menu', question, context, options, multi: false, answerable: true, dialog, signature: hashOf([dialog, selected]) }
}

/** The question tabs a narrow pane wrapped over a few rows, as the one row a wide pane draws (`TAB_BAR_ASK`). */
function joinWrappedAskBar(rows: string[], quoted: boolean[]): { rows: string[]; quoted: boolean[] } {
    const start = findLast(rows, (line) => TAB_BAR_ASK_START.test(line.trim()))
    if (start < 0 || TAB_BAR_ASK_END.test(rows[start].trim())) return { rows, quoted }
    for (let end = start + 1; end < rows.length && end <= start + TAB_BAR_ASK_WRAP_ROWS; end++) {
        const line = rows[end].trim()
        if (NUMBERED_OPTION.test(line) || /[?？]$/.test(line)) break
        if (!TAB_BAR_ASK_END.test(line)) continue
        const bar = `${rows[start].replace(/\s+$/, '')}  ${rows.slice(start + 1, end + 1).map((row) => row.trim()).join('  ')}`
        return { rows: [...rows.slice(0, start), bar, ...rows.slice(end + 1)], quoted: [...quoted.slice(0, start), false, ...quoted.slice(end + 1)] }
    }
    return { rows, quoted }
}

/**
 * Claude's AskUserQuestion: the first row of its question, or -1. The question is every row between its
 * header (the tab bar, or « ☐ Color » for one question) and the first option — 2.1.322 wraps a long one
 * in a «│» quote bar, and it need not end in «?» («Pick a color», «…권했습니다.)» — fb-1110 4f10a0fc: the
 * row ending in «?» was looked for, none was, and the card named its key hint as the question).
 * Not the review of the answers nor a plan approval: their question is a row of its own under more rows.
 */
function claudeQuestionRows(above: string[], quoted: boolean[]): number {
    const header = findLast(above, (line) => isTabBar(line.trim()) || QUESTION_HEADER.test(line.trim()) || ASK_HEADER.test(line.trim()))
    if (header < 0 || header === above.length - 1) return -1
    const block = above.slice(header + 1).map((line) => line.trim())
    const allQuoted = quoted.slice(header + 1, above.length).every(Boolean)
    if ((block.length > QUESTION_WRAP_ROWS * 2 && !allQuoted) || block.some((line) => REVIEW_QUESTION.test(line) || PLAN_QUESTION.test(line))) return -1
    return header + 1
}

/**
 * The screen with an AskUserQuestion's preview column cut off its rows (see PREVIEW_BOX_TOP): its box
 * edges were read as part of the options' labels, its lines as more labels. Other screens come back as
 * they were. Cut at the box's edge character, not a column: a wide (Hangul) cell is one character.
 * `previewLines`: what was cut off — the box's rows without its own left and right edges (f7bff999: the
 * card showed nothing of the preview the question was about).
 */
function withoutPreview(screen: string[]): { rows: string[]; preview: boolean; previewLines: string[] } {
    const top = screen.findIndex((line) => PREVIEW_BOX_TOP.test(line))
    if (top < 0) return { rows: screen, preview: false, previewLines: [] }
    let bottom = -1
    for (let row = top + 1; row < screen.length && bottom < 0; row++) if (PREVIEW_BOX_BOTTOM.test(screen[row])) bottom = row
    if (bottom < 0) return { rows: screen, preview: false, previewLines: [] }
    const previewLines: string[] = []
    const rows = screen.map((line, row) => {
        if (row > bottom && row <= bottom + 3) {
            const notes = line.search(PREVIEW_NOTES)
            if (notes >= 0) return line.slice(0, notes)
        }
        if (row < top || row > bottom) return line
        const edge = line.search(PREVIEW_EDGE)
        if (row > top && row < bottom) {
            const inside = edge < 0 ? '' : line.slice(edge).trim().replace(/^│ ?/, '').replace(/ ?│$/, '')
            previewLines.push(inside.replace(/\s+$/, ''))
        }
        return edge < 0 ? line : line.slice(0, edge)
    })
    while (previewLines.length > 0 && previewLines[0] === '') previewLines.shift()
    while (previewLines.length > 0 && previewLines[previewLines.length - 1] === '') previewLines.pop()
    return { rows, preview: true, previewLines: previewLines.slice(0, PREVIEW_MAX_LINES) }
}

function findLast(lines: string[], test: (line: string) => boolean): number {
    for (let index = lines.length - 1; index >= 0; index--) if (test(lines[index])) return index
    return -1
}

/** The question tabs over the question, read from the bar's marks; none when no bar sits between it and the panel's rule. */
function readSteps(above: string[], questionAt: number): PromptStep[] | undefined {
    for (let row = (questionAt >= 0 ? questionAt : above.length) - 1; row >= 0; row--) {
        const line = above[row].trim()
        if (INPUT_BOX_RULE.test(line)) return undefined
        if (TAB_BAR_ASK.test(line)) {
            const named = line.split(/\s{2,}/).slice(1)
            return named.map((tab, at) => (at === named.length - 1 ? { label: tab, answered: false, submit: true as const } : { label: tab.replace(/\s*✔$/, ''), answered: /✔$/.test(tab) }))
        }
        if (!TAB_BAR.test(line)) continue
        const tabs = line.replace(/^←\s*/, '').replace(/\s*→\s*$/, '').split(/\s{2,}/).filter(Boolean)
        return tabs.map((tab) => {
            const mark = tab[0]
            const label = tab.slice(1).trim()
            return mark === '✔' ? { label, answered: false, submit: true as const } : { label, answered: mark === '☒' || mark === '☑' }
        })
    }
    return undefined
}

/**
 * The review's answers, one line each: `● Which fruits?` over `→ Apple, Cherry` becomes
 * "Which fruits? → Apple, Cherry"; a line opening neither continues the one above (a wrapped answer).
 */
function reviewAnswers(above: string[], questionAt: number): string[] {
    let top = questionAt - 1
    while (top >= 0 && !isTabBar(above[top].trim()) && !INPUT_BOX_RULE.test(above[top].trim())) top--
    const askBar = top >= 0 && TAB_BAR_ASK.test(above[top].trim())
    const items: string[] = []
    for (const raw of above.slice(top + 1, questionAt)) {
        const line = raw.trim()
        const pair = askBar ? ASK_REVIEW_ANSWER.exec(line) : null
        if (pair) {
            items.push(`${pair[1]} → ${pair[2]}`)
            continue
        }
        if (/^●\s+/.test(line)) items.push(line.replace(/^●\s+/, ''))
        else if (/^→\s+/.test(line) && items.length > 0) items[items.length - 1] += ` → ${line.replace(/^→\s+/, '')}`
        else if (items.length > 0 && line) items[items.length - 1] += ` ${line}`
    }
    return items.slice(0, REVIEW_MAX_LINES)
}

interface PlanApproval {
    question: string
    /** the rows a narrow pane wrapped the question over */
    questionRows: number
    /** The plan's rows as the card shows them. */
    lines: string[]
    /** The same rows as drawn, a table's columns still apart. */
    rows: string[]
    /** Every word of the plan on screen, its lines as they were before the pane wrapped them. */
    words: string
    /** The plan is on screen from its first row to its last: the dialog's edge and title over it, both its rules, and no sign of more. */
    whole: boolean
    /** the rows begin, end where the plan does */
    first: boolean
    last: boolean
    fileNameEnd: string | null
}

/** Claude's plan approval, or null when the dialog on screen is another one. `optionRows`: the drawn rows from its first option down. */
function readPlan(screen: string[], optionRows: number): PlanApproval | null {
    const rows = screen.map(clean)
    const drawnRows = rows.flatMap((row, at) => (row.trim() ? [at] : []))
    const firstOption = drawnRows.at(-optionRows) ?? -1
    if (firstOption < 0) return null
    const under = rows.slice(firstOption).map((row) => row.trim())
    const fileNameEnd = planHintFile(under)
    const rule = findLast(rows.slice(0, firstOption), (row) => INPUT_BOX_RULE.test(row.trim()))
    const asking = rows.slice(rule < 0 ? Math.max(0, firstOption - QUESTION_WRAP_ROWS) : rule + 1, firstOption).map((row) => row.trim()).filter(Boolean)
    const from = rule < 0 ? Math.max(0, findLast(asking, (row) => /^(?:Would you|Claude has)\b/i.test(row))) : 0
    const question = asking.slice(from).join(' ')
    const named = PLAN_QUESTION.test(question) || fileNameEnd !== null || under.some((row) => PLAN_CUSTOM.test(NUMBERED_OPTION.exec(row)?.[3] ?? ''))
    if (!named || !PLAN_ASKS.test(question)) return null

    const panel = screen.slice(0, rule < 0 ? firstOption : rule).filter((row) => row.trim())
    const isTop = (row: string): boolean => DIALOG_TOP.test(row) || FULLSCREEN_DIALOG_TOP.test(row)
    const top = findLast(panel, isTop)
    // a plan may quote such a dialog: with two of them, where this one begins is not known
    const tops = panel.filter((row, at) => isTop(row) && PLAN_TITLE.test(panel[at + 1]?.trim() ?? '')).length
    // only the dialog's own title stands right under its edge, or first on the screen; the plan may hold the same words
    const titled = PLAN_TITLE.test(panel[top + 1]?.trim() ?? '')
    const body = panel.slice(top + (titled ? 2 : 1))
    if (PLAN_INTRO.test(body[0]?.trim() ?? '')) body.shift()
    const isEdge = (row: string | undefined): boolean => PLAN_EDGE.test(row?.trim() ?? '')
    // Claude draws its arrows on the first and the last row it shows of the plan; others are the plan's own
    const isScrollMark = (row: string, at: number): boolean => PLAN_SCROLL_ARROW.test(row) && (at === panel.length - 1 || (at > 0 && isTop(panel[at - 1])))
    const cutOff = under.some((row) => PLAN_MORE_ROWS.test(row)) || panel.some(isScrollMark)
    const [first, last] = [titled && isEdge(body[0]), body.length > 1 && isEdge(body.at(-1))]
    const bodyFrom = panel.length - body.length
    const text = body.map((row, at) => (isScrollMark(row, bodyFrom + at) ? row.replace(PLAN_SCROLL_ARROW, '') : row))
    const written = text.filter((row) => clean(row).trim() && !DIVIDER.test(clean(row)) && !SEPARATOR.test(clean(row).trim()))
    return {
        question,
        questionRows: asking.length - from,
        lines: written.map((row) => clean(row).trim()),
        rows: written,
        words: unwrap(text),
        whole: first && last && tops === 1 && !cutOff,
        first,
        last,
        fileNameEnd
    }
}

export const KEYS = {
    up: '\x1b[A',
    down: '\x1b[B',
    enter: '\r',
    esc: '\x1b',
    tab: '\t'
} as const

/** One step of an answer: a key, or text typed as it is. */
export type AnswerStep = { key: string } | { text: string }

export class PromptAnswerError extends Error {}

/**
 * The keys that give `answer` to `menu`: arrows from the highlighted option to
 * the chosen one, then Enter. "Type something." takes the words typed into its
 * row, then Enter (no Enter before — the row is already the text field).
 * A multiple choice: Enter on each row whose tick differs from the answer, then
 * Enter on its Next/Submit row. Codex's "No … (esc)": Esc.
 * The answer's shape is checked here: a phone sends it as JSON.
 */
export function answerSteps(menu: PromptMenu, answer: PromptAnswer): AnswerStep[] {
    if (!menu.answerable) throw new PromptAnswerError('Answer this question in the terminal.')
    if (!answer || typeof answer !== 'object') throw new PromptAnswerError('Pick an option or type an answer.')
    const submit = menu.submitRow
    /** where the cursor stops for an option: the Next/Submit row sits between two options */
    const position = (index: number): number => (submit && index > submit.after ? index + 1 : index)
    const selectedIndex = menu.options.findIndex((option) => option.selected)
    let cursor = selectedIndex >= 0 ? position(selectedIndex) : submit?.selected ? submit.after + 1 : -1
    const steps: AnswerStep[] = []
    const moveTo = (to: number): void => {
        if (cursor < 0) throw new PromptAnswerError('No option is highlighted on screen.')
        const key = to > cursor ? KEYS.down : KEYS.up
        for (let i = 0; i < Math.abs(to - cursor); i++) steps.push({ key })
        cursor = to
    }
    const typed = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '')

    if ('optionIndices' in answer) {
        if (!menu.multi || !submit) throw new PromptAnswerError('This question takes one answer.')
        const indices = answer.optionIndices
        if (!Array.isArray(indices) || indices.some((index) => !Number.isInteger(index) || menu.options[index]?.checked === undefined || menu.options[index].custom)) {
            throw new PromptAnswerError('That option is not on screen.')
        }
        if ('customText' in answer && typeof answer.customText !== 'string') throw new PromptAnswerError('Type the answer as text.')
        const text = typed(answer.customText)
        if (indices.length === 0 && !text) throw new PromptAnswerError('Pick one or more options.')
        const wanted = new Set(indices)
        for (const option of menu.options) {
            if (option.checked === undefined || option.custom || wanted.has(option.index) === option.checked) continue
            moveTo(position(option.index))
            steps.push({ key: KEYS.enter })
        }
        if (text) {
            const custom = menu.options.find((option) => option.custom)
            if (!custom) throw new PromptAnswerError('This question takes no typed answer.')
            // typing into the row ticks it (ovis prompt.ts:457, measured on 2.1.301)
            moveTo(position(custom.index))
            steps.push({ text })
        }
        moveTo(submit.after + 1)
        steps.push({ key: KEYS.enter })
        return steps
    }
    if ('customText' in answer) {
        if (menu.multi) throw new PromptAnswerError('Tick the options, then go on.')
        const custom = menu.options.find((option) => option.custom)
        const text = typed(answer.customText)
        if (!custom) throw new PromptAnswerError('This question takes no typed answer.')
        if (!text) throw new PromptAnswerError('Type an answer first.')
        moveTo(position(custom.index))
        // Codex's «None of the above» takes its words in a notes line Tab opens (measured, 0.166)
        const notes = menu.agent === 'codex' && menu.kind === 'question' ? [{ key: KEYS.tab }] : []
        return [...steps, ...notes, { text }, { key: KEYS.enter }]
    }
    if (!('optionIndex' in answer) || !Number.isInteger(answer.optionIndex)) throw new PromptAnswerError('Pick an option or type an answer.')
    const target = menu.options[answer.optionIndex]
    if (!target) throw new PromptAnswerError('That option is not on screen.')
    if (target.custom) throw new PromptAnswerError('Type the answer for this option.')
    if (target.checked !== undefined) throw new PromptAnswerError('Tick the options, then go on.')
    if (target.escape) return [{ key: KEYS.esc }]
    moveTo(position(target.index))
    return [...steps, { key: KEYS.enter }]
}

/**
 * The option that must be highlighted when the first key that is no arrow goes (main reads the
 * screen again right before it): -1 for a multiple choice's Next/Submit row. Esc moves nothing:
 * the highlight stays where the menu had it.
 */
export function confirmTarget(menu: PromptMenu, answer: PromptAnswer): number {
    const selected = menu.options.findIndex((option) => option.selected)
    if ('optionIndices' in answer) {
        const wanted = new Set(answer.optionIndices)
        const toggle = menu.options.find((option) => option.checked !== undefined && !option.custom && wanted.has(option.index) !== option.checked)
        if (toggle) return toggle.index
        if (typeof answer.customText === 'string' && answer.customText.trim()) return menu.options.findIndex((option) => option.custom)
        return -1
    }
    if ('customText' in answer) return menu.options.findIndex((option) => option.custom)
    return menu.options[answer.optionIndex]?.escape ? selected : answer.optionIndex
}
