/**
 * Questions an agent CLI can ask before a restored session gets back to work,
 * answered so the restore actually restores. Only for sessions the app resumes
 * (`--resume` / `resume`): the conversation already ran in that folder, so the
 * answers only give back what the restart took away. A session started fresh is
 * left to the person.
 *
 * Seen 2026-10-01:
 * - Claude Code 2.1.286 asks "Is this a project you created or one you trust?"
 *   in any folder without a trust record — always in the home folder, which it
 *   never records. The cursor starts on "No, exit"; a stray Enter quits.
 * - Codex 0.155.1 asks to update whenever a newer release exists, with
 *   "1. Update now (runs brew upgrade …)" highlighted — Enter would upgrade.
 *   We pick "2. Skip": the session comes back and nothing is installed.
 * - Codex asks "Do you trust the contents of this directory?" with
 *   "1. Yes, continue" highlighted; it records the answer, so a restored
 *   session in a folder it already ran in rarely sees it.
 */

/** The highlighted option starts with a pointer glyph. */
const OPTION_CURSOR = /^\s*[❯›>]\s/
/** The first row of an agent's input box: the same glyph, or `!`. */
const INPUT_ROW = /^\s*(?:[❯›>]\s|!)/
/** Rows above or below the wanted option where the highlighted one can be. */
const OPTION_WINDOW = 3
const ARROW_DOWN = '\x1b[B'
const ARROW_UP = '\x1b[A'
const ENTER = '\r'

const CLAUDE_TRUST = /Yes, I trust this (?:folder|repository)/
const REPOSITORY_TITLE = /^\s*Trust this repository\?\s*$/
const REPOSITORY_YES = /^\s*(?:[❯›>]\s*)?Yes, I trust this repository\s*$/
const CLAUDE_TRUST_YES = /^\s*(?:[❯›>]\s*)?Yes, I trust this folder(?: and its repository)?\s*$/
const CLAUDE_TRUST_NO = /^\s*(?:[❯›>]\s*)?No, exit\s*$/
/** All that Claude Code 2.1.345–2.1.358 draws under the options, down to 30 columns (where the hint's last word wraps). */
const CLAUDE_TRUST_FOOTER = /^\s*(?:$|enter to confirm|(?:to\s+)?cancel\s*$|Trusting:)/i
/** Antigravity asks in the same words; its model row is under this hint (1.5.16). */
const AGY_TRUST_HINT = /^\s*↑\/↓ Navigate\b/
// The bordered "│ … Update available!" banner stays after Skip.
const CODEX_UPDATE = /^\s*(?:✨\s*)?Update available(?:!|\s+·\s+\d)/
const CODEX_UPDATE_SKIP = /^\s*(?:[❯›>]\s*)?2\.\s*Skip\s*$/
/** Measured: "2" alone picks Skip and closes the question. */
const CODEX_SKIP_KEY = '2'
const CODEX_TRUST = /Do you trust the contents of this directory|Trust this folder\?/
const CODEX_TRUST_YES = /\bYes, continue\b|\bTrust and continue\b/

/** How long after a resume a question may still appear. Agents take seconds to start under load. */
export const STARTUP_PROMPT_WATCH_MS = 60_000

/**
 * Gap between key presses. Sent as one write, "arrow + Enter" reached Claude
 * Code as a single chunk and was ignored — the real dialog stayed on "No, exit"
 * while the mock accepted it (2026-10-01). Separate writes are read as keys.
 */
const KEY_GAP_MS = 120

/** Arrows from the highlighted option to `target`, then Enter. Null when no highlighted option is near it. */
function moveToAndConfirm(lines: string[], target: number): string[] | null {
    // The highlighted option is the pointer row nearest to the target: the
    // agent's own input prompt ("❯ …") can sit a few rows above and must not win.
    let cursor = -1
    for (let distance = 0; distance <= OPTION_WINDOW && cursor < 0; distance++) {
        for (const row of [target - distance, target + distance]) {
            if (row >= 0 && row < lines.length && OPTION_CURSOR.test(lines[row])) {
                cursor = row
                break
            }
        }
    }
    if (cursor < 0) return null
    const distance = target - cursor
    return [...Array<string>(Math.abs(distance)).fill(distance > 0 ? ARROW_DOWN : ARROW_UP), ENTER]
}

/**
 * Keys, one per press, that get past the question on screen — or null when
 * none of the known startup questions is showing.
 */
export function startupPromptAnswer(screenLines: string[], roots?: readonly string[] | null): string[] | null {
    // Only the last dialog can be live, and only while nothing but its own rows is under it.
    const trustYes = screenLines.findLastIndex((line) => CLAUDE_TRUST.test(line))
    if (trustYes >= 0) {
        const choice = screenLines[trustYes]
        if (choice.includes('repository') && /\bhome\s+folder\b/i.test(screenLines.join(' '))) return null
        const title = screenLines.findLastIndex(line => REPOSITORY_TITLE.test(line))
        if (title >= 0 || REPOSITORY_YES.test(choice)) {
            if (!roots || title < 0 || !REPOSITORY_YES.test(choice)) return null
            const above = screenLines.slice(title + 1, trustYes - 1).map(row => row.trim()).filter(Boolean)
            const options = screenLines.slice(trustYes - 1, trustYes + 1)
            const footer = screenLines.slice(trustYes + 1).join(' ').trim().replace(/\s+/g, ' ')
            if (!roots.includes(above[0]) || above.some(row => INPUT_ROW.test(row) || CLAUDE_TRUST.test(row)) ||
                !CLAUDE_TRUST_NO.test(options[0]) || options.filter(row => OPTION_CURSOR.test(row)).length !== 1 ||
                !/^enter to confirm · esc to cancel$/i.test(footer)) return null
            return moveToAndConfirm(options, 1)
        }
        const isNo = (row: number): boolean => CLAUDE_TRUST_NO.test(screenLines[row] ?? '')
        if (!CLAUDE_TRUST_YES.test(screenLines[trustYes]) || !(isNo(trustYes - 1) || isNo(trustYes + 1))) return null
        const options = screenLines.slice(Math.max(0, trustYes - 1), trustYes + 2)
        const under = screenLines.slice(trustYes + (isNo(trustYes + 1) ? 2 : 1))
        const isLive = under.some((line) => AGY_TRUST_HINT.test(line))
            ? !under.some((line) => INPUT_ROW.test(line))
            : under.every((line) => CLAUDE_TRUST_FOOTER.test(line))
        return isLive && options.some((line) => OPTION_CURSOR.test(line)) ? moveToAndConfirm(screenLines, trustYes) : null
    }

    const start = screenLines.findLastIndex((line) => CODEX_UPDATE.test(line) || CODEX_TRUST.test(line))
    if (start < 0) return null
    const menu = screenLines.slice(start)
    const footer = menu.findLast((line) => line.trim())?.trim() ?? ''
    if (CODEX_UPDATE.test(menu[0])) {
        return /^(?:Press enter to continue|enter continue · esc skip)$/i.test(footer) &&
            menu.some((line) => CODEX_UPDATE_SKIP.test(line)) ? [CODEX_SKIP_KEY] : null
    }

    if (!/^(?:Press enter to continue|enter continue · esc (?:quit|back · ⌃c quit))$/i.test(footer)) return null
    const yes = menu.findIndex((line) => CODEX_TRUST_YES.test(line))
    return yes >= 0 ? moveToAndConfirm(menu, yes) : null
}

/** The slice of an xterm Terminal the watcher reads. */
export interface PromptWatchTerminal {
    rows: number
    buffer: { active: { baseY: number; getLine(row: number): { translateToString(trimRight?: boolean): string } | undefined } }
    onWriteParsed(listener: () => void): { dispose(): void }
}

/**
 * Agents draw a question before they read keys: arrows sent the moment the
 * dialog appeared were ignored on a real restore (2026-10-01). Answering once
 * the screen has been still this long worked.
 */
const SETTLE_MS = 1_500
/** Codex can ask twice in a row (update, then trust); a few retries on top. */
const MAX_ANSWERS = 5

/** The rows the program draws on, also while the person has scrolled up to read. */
function screenLines(term: PromptWatchTerminal): string[] {
    const buffer = term.buffer.active
    const lines: string[] = []
    for (let row = 0; row < term.rows; row++) {
        lines.push(buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '')
    }
    return lines
}

/**
 * Watches a just-restored session and answers each known startup question once
 * the screen settles. Stops after STARTUP_PROMPT_WATCH_MS or MAX_ANSWERS
 * answers. Returns a stop function. `isCaughtUp`: false while output was handed
 * to the terminal and is not on it yet — what it shows then answers nothing.
 */
export function watchStartupPrompts(
    term: PromptWatchTerminal, send: (key: string) => void, isCaughtUp: () => boolean = () => true,
    repository?: () => Promise<string[] | null>
): () => void {
    let done = false
    let answers = 0
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    const stop = (): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        clearTimeout(settleTimer)
        subscription.dispose()
    }
    let revision = 0
    const answerIfAsked = async (): Promise<void> => {
        if (done || !isCaughtUp()) return
        const current = revision
        const rows = screenLines(term)
        const checksRoot = rows.findLast(row => CLAUDE_TRUST.test(row))?.includes('repository')
        const roots = checksRoot ? await repository?.().catch(() => null) : null
        if (checksRoot && !roots) return
        if (done || current !== revision || !isCaughtUp()) return
        const keys = startupPromptAnswer(rows, roots)
        if (!keys) return
        if (answers >= MAX_ANSWERS) {
            stop()
            return
        }
        answers++
        let unread = false
        keys.forEach((key, index) => setTimeout(() => {
            unread ||= done || !isCaughtUp()
            if (roots && !unread) {
                const live = startupPromptAnswer(screenLines(term), roots)
                unread = !live || (index === 0 && current !== revision) || live[0] !== key
            }
            if (!unread) send(key)
        }, index * KEY_GAP_MS))
        // Look again after the keys went out, even if the program prints nothing.
        clearTimeout(settleTimer)
        settleTimer = setTimeout(answerIfAsked, keys.length * KEY_GAP_MS + SETTLE_MS)
    }
    // Every write restarts the quiet window; an answer goes out once it has been quiet.
    const subscription = term.onWriteParsed(() => {
        revision++
        clearTimeout(settleTimer)
        settleTimer = setTimeout(answerIfAsked, SETTLE_MS)
    })
    const timer = setTimeout(stop, STARTUP_PROMPT_WATCH_MS)
    return stop
}
