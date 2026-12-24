import { useSyncExternalStore } from 'react'

export interface KeptDraft<Status> {
    text: string
    status: Status
}

/**
 * What is written in a small box that comes and goes (an inbox reply, a bot's Wake line), by whom it is for, until it is
 * sent or the app quits. What became of a send lands here too, so it is there when its box was closed meanwhile.
 */
export function keptDrafts<Status>(idle: Status) {
    const none: KeptDraft<Status> = { text: '', status: idle }
    let drafts: ReadonlyMap<string, KeptDraft<Status>> = new Map()
    const listeners = new Set<() => void>()
    const subscribe = (listener: () => void): (() => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
    }
    const get = (id: string): KeptDraft<Status> => drafts.get(id) ?? none
    const set = (id: string, change: Partial<KeptDraft<Status>>): void => {
        const next = { ...get(id), ...change }
        const all = new Map(drafts)
        if (next.text === '' && next.status === idle) all.delete(id)
        else all.set(id, next)
        drafts = all
        for (const listener of listeners) listener()
    }
    return {
        get,
        set,
        /** `text` went out: only what was typed since stays. */
        sent: (id: string, text: string, status: Status): void => set(id, { status, ...(get(id).text === text ? { text: '' } : {}) }),
        use: (id: string): KeptDraft<Status> => useSyncExternalStore(subscribe, () => get(id)),
        useAll: (): ReadonlyMap<string, KeptDraft<Status>> => useSyncExternalStore(subscribe, () => drafts)
    }
}
