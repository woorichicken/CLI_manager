import { useCallback, useEffect, useState } from 'react'
import type { BotSaveResult } from '../../../../shared/bots'
import { keepsLockedLines } from '../../../../shared/bots'

/** What an edit starts from: the text as read and its version. */
export interface EditBase {
    text: string
    revision: string
}

interface Draft {
    text: string
    base: EditBase
}

/** Unsaved edits by bot and part: they outlast picking another bot, the job form and closing the tab — not the app. */
const drafts = new Map<string, Draft>()
/** Saves on their way, by the same key: the editor of a bot picked again meanwhile waits for its save as the one that began it did. */
const sends = new Map<string, Promise<BotSaveResult>>()

export interface BotEdit {
    /** Null while it is only read. */
    text: string | null
    dirty: boolean
    saving: boolean
    /** The file is another version than the edit was made on: nothing is saved until the person picks one. */
    changed: boolean
    /** «Keep mine» can save: the newer version has been read. */
    canKeepMine: boolean
    /** A hidden line was changed or removed: it cannot be saved like that. */
    lockedTouched: boolean
    message: { text: string; bad: boolean } | null
    start: () => void
    change: (text: string) => void
    cancel: () => void
    save: () => Promise<void>
    readAgain: () => void
    keepMine: () => Promise<void>
}

/**
 * One editable part of a bot's home. `current` is it as last read (null: not editable now); `onSave` saves over one
 * version and `reread` resolves once the file has been read again.
 */
export function useBotEdit(key: string, current: EditBase | null, onSave: (text: string, revision: string) => Promise<BotSaveResult>, reread: () => Promise<void>): BotEdit {
    const [draft, setDraft] = useState<Draft | null>(() => drafts.get(key) ?? null)
    const [saving, setSaving] = useState(() => sends.has(key))
    const [refused, setRefused] = useState(false)
    const [message, setMessage] = useState<BotEdit['message']>(null)

    const put = useCallback((next: Draft | null): void => {
        if (next) drafts.set(key, next)
        else drafts.delete(key)
        setDraft(next)
    }, [key])

    // the same text under another revision (that Mac's app restarted) is no change
    const newer = draft !== null && current !== null && current.text !== draft.base.text && current.text !== draft.text
    const changed = draft !== null && (newer || refused)

    const settle = useCallback((result: BotSaveResult): void => {
        setSaving(false)
        setDraft(drafts.get(key) ?? null)
        if (result.ok) {
            setRefused(false)
            setMessage({ text: 'Saved.', bad: false })
            return
        }
        if (result.changed) setRefused(true)
        else setMessage({ text: result.message, bad: true })
    }, [key])

    useEffect(() => {
        const running = sends.get(key)
        if (!running) {
            // it ended between the first draw and here
            setSaving(false)
            setDraft(drafts.get(key) ?? null)
            return
        }
        let here = true
        void running.then((result) => {
            if (here) settle(result)
        })
        return () => { here = false }
    }, [key, settle])

    const send = async (text: string, base: EditBase): Promise<void> => {
        setSaving(true)
        setMessage(null)
        const save = async (): Promise<BotSaveResult> => {
            try {
                const result = await onSave(text, base.revision)
                await reread()
                if (result.ok) drafts.delete(key)
                return result
            } catch (error) {
                return { ok: false, message: error instanceof Error ? error.message : String(error) }
            }
        }
        const running = save().finally(() => sends.delete(key))
        sends.set(key, running)
        settle(await running)
    }

    const dirty = draft !== null && draft.text !== (changed ? draft.base.text : current?.text ?? draft.base.text)
    const lockedTouched = draft !== null && !keepsLockedLines(draft.base.text, draft.text)
    return {
        text: draft?.text ?? null,
        dirty,
        saving,
        changed,
        canKeepMine: changed && newer && !saving,
        lockedTouched,
        message,
        start: () => {
            if (!current) return
            setRefused(false)
            setMessage(null)
            put({ text: current.text, base: current })
        },
        change: (text) => {
            if (!draft) return
            setMessage(null)
            put({ ...draft, text })
        },
        cancel: () => {
            setRefused(false)
            setMessage(null)
            put(null)
        },
        save: async () => {
            if (!draft || saving || changed || lockedTouched) return
            if (!dirty) {
                put(null)
                return
            }
            // its Mac could not be read just now: the save is still tried on the version the edit began with, and says why not
            await send(draft.text, current ?? draft.base)
        },
        readAgain: () => {
            if (!current) return
            setRefused(false)
            setMessage(null)
            put({ text: current.text, base: current })
        },
        keepMine: async () => {
            if (!draft || !current || !newer || saving) return
            await send(draft.text, current)
        }
    }
}
