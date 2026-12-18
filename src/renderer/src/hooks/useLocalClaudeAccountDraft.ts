import { useEffect, useState } from 'react'
import type { LocalClaudeAccountView } from '../../../shared/localClaudeAccount'

const NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
export const ACCOUNT_NAME_RULE = 'A name is letters, digits, - and _ (at most 64).'
const NOT_SAVED = 'Not saved: a name is letters, digits, - and _ (at most 64).'
const NOT_SAVED_FAILED = 'Not saved: the app could not store the account. Try Save again.'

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
    revealRequest: number
    reveal: () => void
    revealed: () => void
    save: () => Promise<boolean>
}

export function useLocalClaudeAccountDraft(isOpen: boolean): LocalClaudeAccountDraft {
    const [saved, setSaved] = useState<LocalClaudeAccountView | null>(null)
    const [mode, setMode] = useState<'none' | 'fixed'>('none')
    const [name, setName] = useState('')
    const [error, setError] = useState<string | null>(null)
    const [revealRequest, setRevealRequest] = useState(0)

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
        setMode('none')
        setName('')
        setError(null)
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
        try {
            const result = await window.api.setLocalClaudeAccount(mode === 'fixed' ? { mode: 'fixed', name: trimmed } : { mode: 'none' })
            if (result.ok) {
                take(result.view)
                return true
            }
            setError(NOT_SAVED)
        } catch {
            setError(NOT_SAVED_FAILED)
        }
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
        revealRequest,
        reveal: () => setRevealRequest((n) => n + 1),
        revealed: () => setRevealRequest(0),
        save
    }
}
