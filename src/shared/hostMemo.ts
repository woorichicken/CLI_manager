import { moveStars, readMemoStars, type MemoEdit, type MemoStars } from './memoStars'

/**
 * The memo of a session that runs on another Mac is that Mac's (decision 0029, 2026-12-23). What this Mac's copy of
 * the session knows about it: `base` is the memo as that Mac last had it; `unsent` is set while what is written here
 * has not reached it, `tooLong` when that Mac refused it for its length. `old`: that Mac's app does not share memos, so the memo here is this Mac's own.
 */
export type HostMemo = { base: string[]; unsent?: true; tooLong?: true } | { old: true }

export interface MemoFields {
    memo?: string
    memoPages?: string[]
    memoStars?: MemoStars
    memoEditedAt?: number
}

export const memoPagesIn = (session: MemoFields): string[] => [session.memo ?? '', ...(session.memoPages ?? [])]

export function starredPagesIn(session: MemoFields): number[] {
    const stars = readMemoStars(session.memoStars)
    return stars ? moveStars(stars, memoPagesIn(session)) : []
}

export function putStarredPages(session: MemoFields, at: readonly number[]): void {
    if (at.length > 0) session.memoStars = { pages: memoPagesIn(session), at: [...at] }
    else delete session.memoStars
}

export function putMemoPages(session: MemoFields, pages: readonly string[], edit?: MemoEdit): void {
    const stars = { pages: memoPagesIn(session), at: starredPagesIn(session) }
    session.memo = pages[0] ?? ''
    if (pages.length > 1) session.memoPages = pages.slice(1)
    else delete session.memoPages
    putStarredPages(session, moveStars(stars, pages, edit))
}

export const isEditTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

/** `null`: when is not known. */
export function putMemoEditedAt(session: MemoFields, at: number | null): void {
    if (at === null) delete session.memoEditedAt
    else session.memoEditedAt = at
}

const trimmed = (pages: readonly string[]): string[] => {
    let end = pages.length
    while (end > 1 && !pages[end - 1].trim()) end--
    return pages.length ? pages.slice(0, end) : ['']
}

/** Blank pages at the end do not make two memos different. */
export function sameMemo(a: readonly string[], b: readonly string[]): boolean {
    const [x, y] = [trimmed(a), trimmed(b)]
    return x.length === y.length && x.every((page, i) => page === y[i])
}

export const isBlankMemo = (pages: readonly string[]): boolean => pages.every((page) => !page.trim())

/** What became of each page of `base` in `side` (null: taken out), and the pages put in before each (and after the last). */
function pageChanges(base: readonly string[], side: readonly string[]): { now: (string | null)[]; added: string[][] } {
    // the longest run of pages both have, in order
    const common = Array.from({ length: base.length + 1 }, () => new Array<number>(side.length + 1).fill(0))
    for (let i = base.length - 1; i >= 0; i--) {
        for (let j = side.length - 1; j >= 0; j--) {
            common[i][j] = base[i] === side[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1])
        }
    }
    const now: (string | null)[] = base.map(() => null)
    const added: string[][] = Array.from({ length: base.length + 1 }, () => [])
    let i = 0
    let j = 0
    while (i < base.length || j < side.length) {
        let nextI = i
        let nextJ = j
        while (nextI < base.length && nextJ < side.length && base[nextI] !== side[nextJ]) {
            if (common[nextI + 1][nextJ] >= common[nextI][nextJ + 1]) nextI++
            else nextJ++
        }
        const matched = nextI < base.length && nextJ < side.length
        if (!matched) {
            nextI = base.length
            nextJ = side.length
        }
        // between two pages both have, the first page there was edited into the first one here, and so on
        while (i < nextI && j < nextJ) now[i++] = side[j++]
        i = nextI
        while (j < nextJ) added[i].push(side[j++])
        if (matched) now[i++] = side[j++]
    }
    return { now, added }
}

/** The fuller of two texts when one only goes on from the other; null when they say different things. */
function goesOn(a: string, b: string, base: string): string | null {
    const [short, long] = a.length <= b.length ? [a, b] : [b, a]
    return short.startsWith(base) && long.startsWith(short) && (short !== base || base === '') && short !== '' ? long : null
}

/**
 * Two memos written from `base` as one: a page changed on one side takes that change, a page changed on both keeps
 * `theirs` in place with `mine` as a page after it.
 */
export function mergeMemos(base: readonly string[], mine: readonly string[], theirs: readonly string[]): string[] {
    if (sameMemo(mine, base) || sameMemo(mine, theirs)) return [...theirs]
    if (sameMemo(theirs, base)) return [...mine]
    const ours = pageChanges(base, mine)
    const other = pageChanges(base, theirs)
    const merged: string[] = []
    for (let i = 0; i <= base.length; i++) {
        merged.push(...other.added[i], ...ours.added[i].filter((page) => page.trim() && !other.added[i].includes(page)))
        if (i === base.length) break
        const [m, t] = [ours.now[i], other.now[i]]
        if (t === base[i] || t === null) {
            // taken out there, edited here: the words stay
            if (m !== null && !(t === null && m === base[i])) merged.push(m)
        } else if (m === base[i] || m === null || m === t || !m.trim()) {
            merged.push(t)
        } else {
            const one = goesOn(m, t, base[i])
            merged.push(...(one !== null ? [one] : t.trim() ? [t, m] : [m]))
        }
    }
    return merged.length ? merged : ['']
}

/** Where the page `before[index]` is in `after`: another Mac's words may have taken its place. */
export function followPage(before: readonly string[], index: number, after: readonly string[]): number {
    const text = before[index] ?? ''
    if (after[index] !== text && text.trim()) {
        const at = after.indexOf(text)
        if (at >= 0) return at
    }
    return Math.max(0, Math.min(index, after.length - 1))
}

/** The page on screen was a new, still empty one, and `after` has another Mac's words there or no such page. */
export function lostEmptyPage(before: readonly string[], index: number, after: readonly string[]): boolean {
    return before.length > 1 && !(before[index] ?? '').trim() && (index >= after.length || after[index].trim() !== '')
}

export function isMemoPages(value: unknown): value is string[] {
    return Array.isArray(value) && value.length > 0 && value.every((page) => typeof page === 'string')
}
