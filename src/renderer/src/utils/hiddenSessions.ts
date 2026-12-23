import type { SessionEntry } from './sessionNavigation'

/** Sessions hidden together (TerminalSession.putAway): the one hidden first, then the rest in sidebar order. */
export interface HiddenSessionGroup {
    id: string
    entries: SessionEntry[]
}

/** The groups in sidebar order. A group whose first session has ended stays, led by the next one. */
export function hiddenSessionGroups(entries: readonly SessionEntry[]): HiddenSessionGroup[] {
    const groups = new Map<string, SessionEntry[]>()
    for (const entry of entries) {
        const id = entry.session.putAway
        if (id) groups.set(id, [...(groups.get(id) ?? []), entry])
    }
    return [...groups].map(([id, members]) => ({
        id,
        entries: [...members.filter((entry) => entry.session.id === id), ...members.filter((entry) => entry.session.id !== id)]
    }))
}
