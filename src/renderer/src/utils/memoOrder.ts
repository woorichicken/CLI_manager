import type { MemoCardItem } from './memoCards'

export type MemoOrder = 'sidebar' | 'edited' | 'name' | 'viewed'

export const MEMO_ORDERS: Array<{ key: MemoOrder; label: string }> = [
    { key: 'sidebar', label: 'Sidebar order' },
    { key: 'edited', label: 'Recently edited' },
    { key: 'name', label: 'Name' },
    { key: 'viewed', label: 'Recently viewed' }
]

/** `items` come in the sidebar's order (closed ones: closed last first), which those that tie or say nothing keep, after the others. */
export function orderMemos(items: readonly MemoCardItem[], order: MemoOrder, viewedIds: readonly string[]): MemoCardItem[] {
    if (order === 'sidebar') return [...items]
    if (order === 'name') return [...items].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    if (order === 'edited') return [...items].sort((a, b) => (b.editedAt ?? 0) - (a.editedAt ?? 0))
    const rank = new Map(viewedIds.map((id, at) => [id, at]))
    const rankOf = ({ sessionId }: MemoCardItem): number => rank.get(sessionId) ?? viewedIds.length
    return [...items].sort((a, b) => rankOf(a) - rankOf(b))
}

const STORAGE_KEY = 'memos-order'

export function storedMemoOrder(): MemoOrder {
    try {
        const stored = localStorage.getItem(STORAGE_KEY)
        return MEMO_ORDERS.find(({ key }) => key === stored)?.key ?? 'sidebar'
    } catch {
        return 'sidebar'
    }
}

export function storeMemoOrder(order: MemoOrder): void {
    try {
        localStorage.setItem(STORAGE_KEY, order)
    } catch {
        // not remembered this time; the order still applies
    }
}
