import { createHmac, randomBytes } from 'crypto'
import { MASK } from '../maskSecrets'
import type { PhoneMemoResponse } from '../../shared/phone'

/**
 * The phone's side of a session memo (decision 0009 amendment 2026-12-02): what it may read, and how a
 * page it sends back is turned into the text the Mac keeps. Pure — no store, no server.
 *
 * Every line leaving the Mac goes through maskSecrets, so the phone never holds the Mac's text where a
 * secret, the home folder or the account name was. Written back as is, that would replace the Mac's
 * original with the mask. So a write is rebuilt against the pad it was made on:
 *   - a page left exactly as the phone was shown it is the Mac's page again;
 *   - on a page the phone changed, a line masked only for the home folder or the account name and left as
 *     shown is the Mac's line again (`~/…` back to the full path); a line the phone edited keeps its `~`;
 *   - a page that hides a secret is read-only on the phone, so no secret is ever put back line by line, and a
 *     changed line still carrying the mask is refused (it would overwrite a secret with the mask).
 */

/** Keyed per run: the revision a phone holds must not let it guess a short secret from the hash. */
const REVISION_KEY = randomBytes(32)

/** The stored pad's version: changes whenever any page does. */
export function memoRevision(pages: readonly string[]): string {
    return createHmac('sha256', REVISION_KEY).update(JSON.stringify(pages)).digest('hex').slice(0, 32)
}

/**
 * How the Mac masks what leaves it. `lines` masks a page's lines together, so a private key's body is hidden
 * with its BEGIN line (masking line by line hides the BEGIN line only); without it, each line on its own.
 */
export interface MemoMask {
    line: (line: string) => string
    lines?: (lines: string[]) => string[]
}

function maskPage(page: string, mask: MemoMask): string {
    const lines = page.split('\n')
    return (mask.lines ? mask.lines(lines) : lines.map((line) => mask.line(line))).join('\n')
}

function maskCount(text: string): number {
    return text.split(MASK).length - 1
}

/** The pad as the phone may see it: masked pages, which of them hide a secret, and its revision. */
export function phoneMemoView(pages: readonly string[], mask: MemoMask): PhoneMemoResponse {
    const masked = pages.map((page) => maskPage(page, mask))
    return {
        pages: masked,
        // a page whose only change is `~` for the home folder reads false: it stays editable (its lines come back)
        hidden: masked.map((page, i) => maskCount(page) > maskCount(pages[i])),
        revision: memoRevision(pages)
    }
}

export type PhoneMemoRestore = { ok: true; pages: string[] } | { ok: false }

/**
 * The pages to store for `submitted`, a write made on `current` (the revision matched). See the module
 * comment; `{ ok: false }` when a changed line still holds the mask.
 *
 * A page that hides a secret is read-only on the phone, so a page the phone changed holds no secret of the
 * Mac's: only lines masked for the home folder or the account name are put back here, never a secret — a
 * `token=[REDACTED]` the person types is not swapped for a key from another page.
 */
export function restorePhoneMemo(current: readonly string[], submitted: readonly string[], mask: MemoMask): PhoneMemoRestore {
    const maskedPages = current.map((page) => maskPage(page, mask))
    const currentLines = current.map((page) => page.split('\n'))
    const usedPages = new Set<number>()
    // the Mac's own lines, so a line the phone did not touch can be told from one it typed
    const rawLines = new Set(currentLines.flat())
    // a masked path line → the original, when it is one original only (two lines masked alike are not guessed)
    const lineOriginal = new Map<string, string | null>()
    const restorable = (line: string, masked: string): boolean => masked !== line && !masked.includes(MASK)
    const pageLineOriginals = currentLines.map((lines) => {
        const own = new Map<string, string | null>()
        for (const line of lines) {
            const masked = mask.line(line)
            if (!restorable(line, masked)) continue
            own.set(masked, own.has(masked) && own.get(masked) !== line ? null : line)
            lineOriginal.set(masked, lineOriginal.has(masked) && lineOriginal.get(masked) !== line ? null : line)
        }
        return own
    })

    const pages: string[] = []
    for (let i = 0; i < submitted.length; i++) {
        const page = submitted[i]
        // the page as shown: at its own place first, then the next one not taken (a page deleted before it)
        let match = i < current.length && !usedPages.has(i) && maskedPages[i] === page ? i : -1
        if (match < 0) match = maskedPages.findIndex((masked, k) => !usedPages.has(k) && masked === page)
        if (match >= 0) {
            usedPages.add(match)
            pages.push(current[match])
            continue
        }
        const ownLines = currentLines[i] ?? []
        const own = pageLineOriginals[i]
        const lines = page.split('\n').map((line, j) => {
            // the same line at the same place, then the line as the Mac wrote it (a literal `~/x` stays `~/x`)
            const atPlace = ownLines[j]
            if (atPlace !== undefined && restorable(atPlace, mask.line(atPlace)) && mask.line(atPlace) === line) return atPlace
            if (ownLines.includes(line)) return line
            const fromPage = own?.get(line)
            if (typeof fromPage === 'string') return fromPage
            const anywhere = lineOriginal.get(line)
            return typeof anywhere === 'string' ? anywhere : line
        })
        // a mask left on a changed line would overwrite a secret with «[REDACTED]» — unless the Mac wrote it so
        if (lines.some((line) => line.includes(MASK) && !rawLines.has(line))) return { ok: false }
        pages.push(lines.join('\n'))
    }
    return { ok: true, pages }
}
