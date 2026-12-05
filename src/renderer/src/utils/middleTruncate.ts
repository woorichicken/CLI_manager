/**
 * Grapheme-safe string splitting for UI truncation.
 *
 * JavaScript's `String.prototype.slice` cuts by UTF-16 code units, which splits
 * surrogate pairs (emoji like 🚀, astral CJK) into unpaired surrogates () and
 * cuts flag / ZWJ emoji sequences in half (fb-1205b 27732bb7).
 */

const graphemeSegmenter =
    typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : null

/** Splits text into user-perceived characters (grapheme clusters when Intl.Segmenter is available, else code points). */
export function splitGraphemes(text: string): string[] {
    if (!text) return []
    if (graphemeSegmenter) {
        return Array.from(graphemeSegmenter.segment(text), (entry) => entry.segment)
    }
    return Array.from(text)
}

export interface MiddleSplit {
    head: string
    tail: string
    headCount: number
    tailCount: number
}

/**
 * Splits a name into head and tail segments for middle truncation, keeping at most
 * `maxTail` (and at most half the graphemes) in the tail without ever splitting a
 * surrogate pair or grapheme cluster.
 */
export function splitMiddleName(name: string, maxTail: number): MiddleSplit {
    const units = splitGraphemes(name)
    const tailCount = Math.min(Math.max(0, maxTail), Math.floor(units.length / 2))
    const headCount = units.length - tailCount
    return {
        head: units.slice(0, headCount).join(''),
        tail: units.slice(headCount).join(''),
        headCount,
        tailCount
    }
}

/** Truncates text to at most `maxUnits` grapheme clusters, appending `…` when cut. */
export function truncateGraphemes(text: string, maxUnits: number): string {
    const units = splitGraphemes(text)
    if (units.length <= maxUnits) return text
    return `${units.slice(0, Math.max(0, maxUnits - 1)).join('').trimEnd()}…`
}
