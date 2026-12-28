import { useEffect, useState } from 'react'
import type { TextHooksState } from '../../../shared/textHooks'

/** The hooks while they are on screen: read once, on every change, and as the window comes back (a tagged file may have changed). */
export function useTextHooks(active = true, revision = 0): { state: TextHooksState | null; failed: boolean } {
    const [read, setRead] = useState<{ state: TextHooksState | null; failed: boolean }>({ state: null, failed: false })
    useEffect(() => {
        if (!active) return
        let latest = 0
        const refresh = (): void => {
            const asked = ++latest
            window.api.getTextHooks()
                .then((state) => { if (asked === latest) setRead({ state, failed: false }) })
                .catch(() => { if (asked === latest) setRead({ state: null, failed: true }) })
        }
        refresh()
        const off = window.api.onTextHooksChanged(refresh)
        window.addEventListener('focus', refresh)
        return () => {
            latest = -1
            off()
            window.removeEventListener('focus', refresh)
        }
    }, [active, revision])
    return read
}
