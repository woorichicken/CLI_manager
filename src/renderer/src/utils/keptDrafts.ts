import { useSyncExternalStore } from 'react'

export interface KeptDraft<Status> {
    text: string
    status: Status
}

/**
 * What is written in a small box that comes and goes (an inbox reply, a bot's Wake line), by whom it is for, until it is
 * sent or the app quits. What became of a send lands here too, so it is there when its box was closed meanwhile.
 * `gap` stands between words that came back and those typed since.
 */
export function keptDrafts<Status>(idle: Status, gap = '\n') {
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
        ids: (): string[] => [...drafts.keys()],
        /**
         * Sends what is in the box, which is empty meanwhile: what is typed then is the next message. Words that did not go
         * (`back`) return in front of it.
         */
        send: async <Result>(id: string, sending: Status, deliver: (text: string) => Promise<Result>, ended: (result: Result) => { status: Status; back: boolean }): Promise<Result> => {
            const { text } = get(id)
            const putBack = (): string => [text, get(id).text].filter((part) => part.trim()).join(gap)
            set(id, { text: '', status: sending })
            try {
                const result = await deliver(text)
                const { status, back } = ended(result)
                set(id, { status, ...(back ? { text: putBack() } : {}) })
                return result
            } catch (error) {
                set(id, { status: idle, text: putBack() })
                throw error
            }
        },
        use: (id: string): KeptDraft<Status> => useSyncExternalStore(subscribe, () => get(id)),
        useAll: (): ReadonlyMap<string, KeptDraft<Status>> => useSyncExternalStore(subscribe, () => drafts)
    }
}
