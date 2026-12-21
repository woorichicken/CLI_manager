import { useEffect, useRef, useState } from 'react'
import type { PluginInstallPreview } from '../../../../shared/plugins'
import { PluginInstallDialog } from './PluginInstallDialog'

/**
 * The install dialog for an agent's request (POST /v1/plugins/install): the same dialog Settings › Plugins shows, opened
 * wherever the person is. A newer request replaces one still open, and the older preview is cancelled.
 */
export function PluginInstallRequests() {
    const [preview, setPreview] = useState<PluginInstallPreview | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const open = useRef<string | null>(null)
    open.current = preview?.token ?? null

    useEffect(() => {
        const off = window.api.onPluginInstallRequest((next) => {
            if (open.current && open.current !== next.token) void window.api.cancelPluginInstall(open.current)
            setError(null)
            setBusy(false)
            setPreview(next)
        })
        return () => {
            off()
            if (open.current) void window.api.cancelPluginInstall(open.current)
        }
    }, [])

    if (!preview) return null
    const cancel = (): void => {
        void window.api.cancelPluginInstall(preview.token)
        setPreview(null)
    }
    const approve = (): void => {
        const token = preview.token
        setBusy(true)
        void window.api
            .approvePluginInstall(token)
            .then((result) => {
                // a newer request may have replaced this dialog meanwhile: leave that one open
                if (open.current !== token) return
                if (result.status === 'ok') setPreview(null)
                else setError(result.message)
            })
            .finally(() => setBusy(false))
    }
    return <PluginInstallDialog preview={preview} busy={busy} error={error} onApprove={approve} onCancel={cancel} askedByAgent />
}
