/**
 * The memo of a session that runs on another Mac is that Mac's (decision 0029, 2026-12-23). What this Mac's copy of
 * the session knows about it: `base` is the memo as that Mac last had it; `unsent` is set while what is written here
 * has not reached it. `old`: that Mac's app does not share memos, so the memo here is this Mac's own.
 */
export type HostMemo = { base: string[]; unsent?: true } | { old: true }

export interface MemoFields {
    memo?: string
    memoPages?: string[]
}

export const memoPagesIn = (session: MemoFields): string[] => [session.memo ?? '', ...(session.memoPages ?? [])]

export function putMemoPages(session: MemoFields, pages: readonly string[]): void {
    session.memo = pages[0] ?? ''
    if (pages.length > 1) session.memoPages = pages.slice(1)
    else delete session.memoPages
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

/** Two memos written from `base` as one. Where both changed the same page, both stay: `theirs` in place, `mine` as a page after. */
export function mergeMemos(base: readonly string[], mine: readonly string[], theirs: readonly string[]): string[] {
    if (sameMemo(mine, base) || sameMemo(mine, theirs)) return [...theirs]
    if (sameMemo(theirs, base)) return [...mine]
    const extra: string[] = []
    let merged = [...theirs]
    if (mine.length === base.length && theirs.length === base.length) {
        merged = theirs.map((page, i) => {
            if (page === base[i]) return mine[i]
            if (mine[i] === base[i] || page.includes(mine[i])) return page
            if (mine[i].includes(page)) return mine[i]
            extra.push(mine[i])
            return page
        })
    } else {
        extra.push(...mine.filter((page) => !base.includes(page)))
    }
    return [...merged, ...extra.filter((page) => page.trim() && !merged.includes(page))]
}

export function isMemoPages(value: unknown): value is string[] {
    return Array.isArray(value) && value.length > 0 && value.every((page) => typeof page === 'string')
}
