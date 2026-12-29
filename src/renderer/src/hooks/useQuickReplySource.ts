import { useEffect, useState } from 'react'
import type { QuickReplySourceView } from '../../../shared/quickReplySource'

/** Whose quick replies are used here (decision 0042); null until read. */
export function useQuickReplySource(): QuickReplySourceView | null {
    const [view, setView] = useState<QuickReplySourceView | null>(null)
    useEffect(() => {
        const read = (): void => void window.api.getQuickReplySource().then(setView, () => {})
        read()
        return window.api.onQuickReplySourceChanged(read)
    }, [])
    return view
}
