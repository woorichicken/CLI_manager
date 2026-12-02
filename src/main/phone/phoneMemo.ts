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
 *   - a line left exactly as shown is the Mac's line again (a path in `~/…` back to the home folder);
 *   - a line that still carries the mask but was changed cannot be put back: the write is refused.
 */

/** Keyed per run: the revision a phone holds must not let it guess a short secret from the hash. */
const REVISION_KEY = randomBytes(32)

/** The stored pad's version: changes whenever any page does. */
export function memoRevision(pages: readonly string[]): string {
    return createHmac('sha256', REVISION_KEY).update(JSON.stringify(pages)).digest('hex').slice(0, 32)
}

function maskPage(page: string, maskLine: (line: string) => string): string {
    return page
        .split('\n')
        .map((line) => maskLine(line))
        .join('\n')
}

function maskCount(text: string): number {
    return text.split(MASK).length - 1
}

/** The pad as the phone may see it: masked pages, which of them hide a secret, and its revision. */
export function phoneMemoView(pages: readonly string[], maskLine: (line: string) => string): PhoneMemoResponse {
    const masked = pages.map((page) => maskPage(page, maskLine))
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
 */
export function restorePhoneMemo(current: readonly string[], submitted: readonly string[], maskLine: (line: string) => string): PhoneMemoRestore {
    const maskedPages = current.map((page) => maskPage(page, maskLine))
    const usedPages = new Set<number>()
    // the Mac's own lines, so a line the phone did not touch can be told from one it typed
    const rawLines = new Set(current.flatMap((page) => page.split('\n')))
    // a masked line → the original, when it is one original only (two lines masked alike are not guessed)
    const lineOriginal = new Map<string, string | null>()
    const pageLineOriginals = current.map((page) => {
        const own = new Map<string, string | null>()
        for (const line of page.split('\n')) {
            const masked = maskLine(line)
            if (masked === line) continue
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
        const own = pageLineOriginals[i]
        const lines = page.split('\n').map((line) => {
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
