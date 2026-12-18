import { useEffect, useState } from 'react'
import type { LocalClaudeAccountView } from '../../../shared/localClaudeAccount'

const NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
export const ACCOUNT_NAME_RULE = 'A name is letters, digits, - and _ (at most 64).'
const NOT_SAVED = 'Not saved: a name is letters, digits, - and _ (at most 64).'

export interface LocalClaudeAccountDraft {
    saved: LocalClaudeAccountView | null
    mode: 'none' | 'fixed'
    setMode: (mode: 'none' | 'fixed') => void
    name: string
    setName: (name: string) => void
    trimmed: string
    nameOk: boolean
    changed: boolean
    error: string | null
    /** Saves the edit if there is one. False when it was not saved — the error says why. */
    save: () => Promise<boolean>
}

/** The Settings window's edit of «Claude account on this Mac»: it lives as long as the window, so the footer Save carries it too. */
export function useLocalClaudeAccountDraft(isOpen: boolean): LocalClaudeAccountDraft {
    const [saved, setSaved] = useState<LocalClaudeAccountView | null>(null)
    const [mode, setMode] = useState<'none' | 'fixed'>('none')
    const [name, setName] = useState('')
    const [error, setError] = useState<string | null>(null)

    const take = (view: LocalClaudeAccountView): void => {
        setSaved(view)
        setMode(view.mode)
        setName(view.mode === 'fixed' ? view.name : '')
        setError(null)
    }

    useEffect(() => {
        if (!isOpen) return
        let cancelled = false
        setSaved(null)
        void window.api.getLocalClaudeAccount().then((view) => { if (!cancelled) take(view) }).catch(() => { if (!cancelled) take({ mode: 'none' }) })
        const stop = window.api.onLocalClaudeAccountChanged(take)
        return () => {
            cancelled = true
            stop()
        }
    }, [isOpen])

    const trimmed = name.trim()
    const nameOk = mode === 'none' || NAME_PATTERN.test(trimmed)
    const changed = saved !== null && (mode !== saved.mode || (mode === 'fixed' && saved.mode === 'fixed' && trimmed !== saved.name))

    const save = async (): Promise<boolean> => {
        if (!changed) return true
        if (!nameOk) {
            setError(NOT_SAVED)
            return false
        }
        const result = await window.api.setLocalClaudeAccount(mode === 'fixed' ? { mode: 'fixed', name: trimmed } : { mode: 'none' })
        if (result.ok) {
            take(result.view)
            return true
        }
        setError(NOT_SAVED)
        return false
    }

    return {
        saved,
        mode,
        setMode: (next) => { setMode(next); setError(null) },
        name,
        setName: (next) => { setName(next); setError(null) },
        trimmed,
        nameOk,
        changed,
        error,
        save
    }
}
