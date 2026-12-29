import { useEffect, useRef, useState } from 'react'
import type { PluginInstallPreview } from '../../../../shared/plugins'
import { PluginInstallDialog } from './PluginInstallDialog'

export function PluginInstallRequests() {
    const [preview, setPreview] = useState<PluginInstallPreview | null>(null)
    const open = useRef<string | null>(null)
    const submitted = useRef(false)
    const waiting = useRef<PluginInstallPreview | null>(null)

    useEffect(() => {
        const off = window.api.onPluginInstallRequest((next) => {
            if (open.current === next.token || waiting.current?.token === next.token) return
            if (submitted.current) {
                if (waiting.current) void window.api.cancelPluginInstall(waiting.current.token)
                waiting.current = next
                return
            }
            if (open.current) void window.api.cancelPluginInstall(open.current)
            open.current = next.token
            setPreview(next)
        })
        return () => {
            off()
            if (open.current) void window.api.cancelPluginInstall(open.current)
            if (waiting.current) void window.api.cancelPluginInstall(waiting.current.token)
            open.current = null
            waiting.current = null
            submitted.current = false
        }
    }, [])

    if (!preview) return null
    const close = (): void => {
        if (open.current !== preview.token) return
        open.current = waiting.current?.token ?? null
        void window.api.cancelPluginInstall(preview.token)
        setPreview(waiting.current)
        waiting.current = null
        submitted.current = false
    }
    return <PluginInstallDialog key={preview.token} preview={preview} onClose={close} askedByAgent
        onSubmit={() => { submitted.current = true }} />
}
