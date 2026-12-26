export interface MemoStars {
    pages: string[]
    at: number[]
}

export interface MemoEdit {
    seen: readonly string[]
    pages: readonly string[]
    from: readonly number[]
}

export const NEW_PAGE = -1
const MIN_KEPT_CHARS = 4

export const placesOf = (pages: readonly string[]): number[] => pages.map((_, i) => i)

const samePages = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((page, i) => page === b[i])

function isEdited(a: string, b: string): boolean {
    if (!a.trim() || !b.trim()) return false
    const [short, long] = a.length <= b.length ? [a, b] : [b, a]
    let head = 0
    while (head < short.length && short[head] === long[head]) head++
    let tail = 0
    while (tail < short.length - head && short[short.length - 1 - tail] === long[long.length - 1 - tail]) tail++
    const kept = head + tail
    return kept * 2 >= long.length || (kept === short.length && short.trim().length >= MIN_KEPT_CHARS)
}

const placesWith = (pages: readonly string[], text: string): number[] => placesOf(pages).filter((i) => pages[i] === text)

export function findPage(before: readonly string[], index: number, after: readonly string[]): number {
    if (samePages(before, after)) return index
    const text = before[index]
    if (text === undefined) return NEW_PAGE
    const stayed = placesOf(before).flatMap((i) => {
        const at = placesWith(after, before[i])
        return before[i] !== text && at.length === 1 && placesWith(before, before[i]).length === 1 ? [{ was: i, is: at[0] }] : []
    })
    const amongTheSame = (i: number, j: number): boolean => stayed.every(({ was, is }) => was < i === is < j)
    const same = placesWith(after, text)
    if (same.length > 0) {
        const [place, ...others] = same.filter((j) => amongTheSame(index, j))
        const isOnly = place !== undefined && others.length === 0 && placesWith(before, text).filter((i) => amongTheSame(i, place)).length === 1
        return isOnly ? place : NEW_PAGE
    }
    const couldBe = (i: number, j: number): boolean => !after.includes(before[i]) && !before.includes(after[j]) && isEdited(before[i], after[j]) && amongTheSame(i, j)
    const found = placesOf(after).filter((j) => couldBe(index, j))
    if (found.length !== 1) return NEW_PAGE
    return placesOf(before).some((i) => i !== index && couldBe(i, found[0])) ? NEW_PAGE : found[0]
}

export function moveStars(stars: MemoStars, after: readonly string[], edit?: MemoEdit): number[] {
    const places = stars.at.map((at) => {
        const seen = edit ? findPage(stars.pages, at, edit.seen) : NEW_PAGE
        if (!edit || seen === NEW_PAGE) return findPage(stars.pages, at, after)
        const mine = edit.from.indexOf(seen)
        if (samePages(edit.pages, after)) return mine
        const theirs = findPage(stars.pages, at, after)
        return theirs !== NEW_PAGE || mine === NEW_PAGE ? theirs : findPage(edit.pages, mine, after)
    })
    return [...new Set(places)].filter((place) => place !== NEW_PAGE).sort((a, b) => a - b)
}

export function setStar(at: readonly number[], place: number, on: boolean): number[] {
    const others = at.filter((other) => other !== place)
    return on ? [...others, place].sort((a, b) => a - b) : others
}

export function readMemoStars(value: unknown): MemoStars | null {
    const { pages, at } = (value && typeof value === 'object' ? value : {}) as Partial<MemoStars>
    if (!Array.isArray(pages) || !pages.every((page) => typeof page === 'string') || !Array.isArray(at)) return null
    const places = placesOf(pages).filter((i) => at.includes(i))
    return places.length > 0 ? { pages, at: places } : null
}

export function readMemoEdit(seen: readonly string[] | undefined, pages: readonly string[], from: unknown): MemoEdit | undefined {
    if (!seen || !Array.isArray(from) || from.length !== pages.length) return undefined
    return from.every((at) => Number.isInteger(at) && at >= NEW_PAGE && at < seen.length) ? { seen, pages, from } : undefined
}
