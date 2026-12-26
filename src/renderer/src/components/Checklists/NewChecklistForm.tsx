import React, { useState } from 'react'

let keptTitle = ''

export interface NewChecklist {
    creating: boolean
    title: string
    write: (title: string) => void
    start: () => void
    cancel: () => void
    create: () => Promise<void>
}

export function useNewChecklist(workspaceId: string | undefined, onCreated: (id: string) => void): NewChecklist {
    const [creating, setCreating] = useState(() => keptTitle !== '')
    const [title, setTitle] = useState(keptTitle)
    const write = (next: string): void => {
        keptTitle = next
        setTitle(next)
    }
    const cancel = (): void => {
        write('')
        setCreating(false)
    }
    return {
        creating,
        title,
        write,
        start: () => setCreating(true),
        cancel,
        create: async () => {
            const sent = title
            if (!sent.trim()) return
            const id = await window.api.createChecklist(sent.trim(), workspaceId)
            if (!id) return
            if (keptTitle === sent) cancel()
            onCreated(id)
        }
    }
}

export function NewChecklistForm({ form, inputRef }: { form: NewChecklist; inputRef: React.RefObject<HTMLInputElement | null> }): React.ReactElement {
    return (
        <form
            onSubmit={(e) => {
                e.preventDefault()
                void form.create()
            }}
            className="flex items-center gap-1.5 mx-3 mb-1.5 px-2 h-7 shrink-0 rounded bg-white/5 border border-sky-500/30"
        >
            <input
                ref={inputRef}
                data-testid="checklist-new-input"
                autoFocus={form.creating}
                value={form.title}
                onChange={(e) => form.write(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key !== 'Escape' || (!form.creating && !form.title)) return
                    e.stopPropagation()
                    form.cancel()
                }}
                placeholder="New checklist title…"
                maxLength={200}
                spellCheck={false}
                className="flex-1 min-w-0 bg-transparent text-xs placeholder-gray-500 outline-none"
            />
            <button type="submit" disabled={!form.title.trim()} className="shrink-0 text-[11px] text-sky-300 disabled:opacity-30">Create</button>
        </form>
    )
}
