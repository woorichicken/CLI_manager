import type { Workspace } from '../shared/types'

interface Parent {
    revision: number
    editing: number
    again: boolean
}

/** The window can edit a worktree while Git is listing it, even before the row is saved. */
export class WorktreeEdits {
    private readonly parents = new Map<string, Parent>()
    private listing = 0

    async watch<T>(read: () => Promise<T>): Promise<T> {
        this.listing++
        try {
            return await read()
        } finally {
            this.listing--
        }
    }

    constructor(private readonly rescan: (id: string) => void) {}

    private parent(id: string): Parent {
        let state = this.parents.get(id)
        if (!state) {
            state = { revision: 0, editing: 0, again: false }
            this.parents.set(id, state)
        }
        return state
    }

    begin(id: string): () => void {
        const state = this.parent(id)
        state.revision++
        state.editing++
        return () => {
            state.revision++
            state.editing--
            if (!state.editing && state.again) this.retry(id)
        }
    }

    /** Compare the rows that determine membership. Other session fields are read afresh at commit. */
    changed(rows: Workspace[], before: Workspace[]): void {
        if (!this.listing) return
        const groups = (list: Workspace[]) => {
            const byParent = new Map<string, string[]>()
            for (const w of list) {
                const id = w.parentWorkspaceId ?? w.id
                if (!this.parents.has(id)) continue
                const group = byParent.get(id) ?? []
                const { sessions, ...row } = w
                group.push(JSON.stringify([row, sessions?.map(s => s.id)]))
                byParent.set(id, group)
            }
            return byParent
        }
        const now = groups(rows)
        const old = groups(before)
        for (const [id, state] of this.parents) {
            if (now.get(id)?.join('\n') !== old.get(id)?.join('\n')) state.revision++
        }
    }

    version(id: string): number | undefined {
        const state = this.parent(id)
        if (!state.editing) return state.revision
        state.again = true
        return undefined
    }

    retry(id: string): void {
        const state = this.parent(id)
        state.again = true
        if (state.editing) return
        // Let the shared Git read settle before asking again.
        setImmediate(() => {
            if (!state.again || state.editing) return
            state.again = false
            this.rescan(id)
        })
    }
}
