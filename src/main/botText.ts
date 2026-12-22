import { createHmac, randomBytes } from 'crypto'
import { homedir } from 'os'
import { BOT_LOCKED_MARK } from '../shared/bots'
import { MASK, maskSecretLines } from './maskSecrets'
import { memoRevision, restorePhoneMemo } from './phone/phoneMemo'

/** Keyed per run: a locked line's mark must not let a short secret be guessed from it. */
const LOCK_KEY = randomBytes(32)
const LOCK_ID_LENGTH = 8

/** The text's version, or that of a file that is not there. */
export function botTextRevision(raw: string | null): string {
    return memoRevision(raw === null ? [] : [raw])
}

function maskCount(text: string): number {
    return text.split(MASK).length - 1
}

/**
 * Lines as the bot screen shows them. A line hiding a secret carries a mark made from the line itself
 * (`token: [REDACTED 1a2b3c4d]`), so the line it stands for is known wherever it is moved and whatever else changed in
 * the file — two hidden lines that would both read `token: [REDACTED]` are never taken for each other.
 */
export function shownBotLines(lines: string[]): { lines: string[]; locked: Map<string, { raw: string; count: number }> } {
    const masked = maskSecretLines(lines, { joinLines: false, homeDir: homedir() }).lines
    const locked = new Map<string, { raw: string; count: number }>()
    const shown = masked.map((line, i) => {
        const raw = lines[i]
        if (maskCount(line) <= maskCount(raw)) return line
        const id = createHmac('sha256', LOCK_KEY).update(raw).digest('hex').slice(0, LOCK_ID_LENGTH)
        const marked = line.split(MASK).join(`[REDACTED ${id}]`)
        locked.set(marked, { raw, count: (locked.get(marked)?.count ?? 0) + 1 })
        return marked
    })
    return { lines: shown, locked }
}

/**
 * The text to keep for `submitted`, an edit of what `shownBotLines` showed of `raw` (both with `\n` line ends). A locked
 * line left as shown is the file's own line again; one that was changed, removed or doubled refuses the edit (null),
 * as does a mask typed into another line. A line masked only for the home folder is put back as a session memo's is
 * (`restorePhoneMemo`).
 */
export function restoreBotText(raw: string, submitted: string): string | null {
    const rawLines = raw.split('\n')
    const own = new Set(rawLines)
    const { locked } = shownBotLines(rawLines)
    const seen = new Map<string, number>()
    const lines: string[] = []
    for (const line of submitted.split('\n')) {
        const original = locked.get(line)
        if (original) {
            seen.set(line, (seen.get(line) ?? 0) + 1)
            lines.push(original.raw)
            continue
        }
        if (BOT_LOCKED_MARK.test(line) && !own.has(line)) return null
        lines.push(line)
    }
    for (const [line, { count }] of locked) if (seen.get(line) !== count) return null
    const restored = restorePhoneMemo([raw], [lines.join('\n')], {
        line: (line) => maskSecretLines([line], { joinLines: false, homeDir: homedir() }).lines[0]
    })
    return restored.ok ? restored.pages[0] : null
}
