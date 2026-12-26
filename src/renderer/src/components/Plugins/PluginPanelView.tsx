import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { PLUGIN_CALL_MESSAGE, PLUGIN_FEEDBACK_MESSAGE, PLUGIN_LOG_MESSAGE, PLUGIN_PANEL_LOG_INPUT_MAX, PLUGIN_PANEL_SANDBOX, PLUGIN_RESULT_MESSAGE } from '../../../../shared/plugins'

interface PluginPanelViewProps {
    pluginId: string
    /** bumping it loads the page again (the header's Reload) */
    reloadKey: number
    onFrameFocus?: () => void
    frameRef?: MutableRefObject<HTMLIFrameElement | null>
    onFeedback?: (data: Record<string, unknown>) => void
}

/**
 * A plugin's panel (decision 0016): its page in a sandboxed frame on `climanager-plugin:` — an opaque origin, so it
 * cannot reach `window.api`. The one way out is the bridge: a message from **this** frame's window calls **this**
 * plugin's server. The plugin id is ours (the frame was made for it), never read from the message.
 */
export function PluginPanelView({ pluginId, reloadKey, onFrameFocus, frameRef, onFeedback }: PluginPanelViewProps) {
    const frame = useRef<HTMLIFrameElement | null>(null)
    const feedback = useRef(onFeedback)
    feedback.current = onFeedback
    const logBudget = useRef({ windowStart: 0, count: 0 })
    const [url, setUrl] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        let live = true
        setUrl(null)
        setError(null)
        void window.api.openPluginPanel(pluginId).then((result) => {
            if (!live) return
            if (result.status === 'ok') setUrl(result.url)
            else setError(result.message)
        })
        return () => {
            live = false
        }
    }, [pluginId, reloadKey])

    useEffect(() => {
        const onMessage = (event: MessageEvent): void => {
            const target = frame.current?.contentWindow
            if (!target || event.source !== target) return
            const data = event.data as { type?: unknown; id?: unknown; method?: unknown; params?: unknown; text?: unknown } | null
            if (!data) return
            if (data.type === PLUGIN_FEEDBACK_MESSAGE) {
                feedback.current?.(data as Record<string, unknown>)
                return
            }
            if (data.type === PLUGIN_LOG_MESSAGE) {
                if (typeof data.text === 'string') {
                    const clipped = data.text.slice(0, PLUGIN_PANEL_LOG_INPUT_MAX)
                    if (clipped.trim()) {
                        // bridge caps at 20/s + 1 summary; guard IPC here too against raw postMessage loops
                        const now = Date.now()
                        if (now - logBudget.current.windowStart >= 1000) {
                            logBudget.current = { windowStart: now, count: 0 }
                        }
                        if (logBudget.current.count < 25) {
                            logBudget.current.count++
                            void window.api.logPluginPanelError(pluginId, clipped).catch(() => undefined)
                        }
                    }
                }
                return
            }
            if (data.type !== PLUGIN_CALL_MESSAGE || typeof data.id !== 'number') return
            const id = data.id
            // the frame's origin is opaque: '*' is the only target a sandboxed frame accepts
            const reply = (message: Record<string, unknown>): void => frame.current?.contentWindow?.postMessage({ type: PLUGIN_RESULT_MESSAGE, id, ...message }, '*')
            void window.api
                .callPlugin(pluginId, typeof data.method === 'string' ? data.method : '', data.params ?? null)
                .then((answer) => reply(answer.ok ? { ok: true, result: answer.result } : { ok: false, error: answer.error }))
                // an IPC failure still settles the page's promise
                .catch((error: unknown) => reply({ ok: false, error: error instanceof Error ? error.message : 'call failed' }))
        }
        window.addEventListener('message', onMessage)
        return () => window.removeEventListener('message', onMessage)
    }, [pluginId])

    // a press inside the frame never reaches the window: its focus says the pane is in use
    useEffect(() => {
        if (!onFrameFocus) return
        const onBlur = (): void => {
            if (document.activeElement === frame.current) onFrameFocus()
        }
        window.addEventListener('blur', onBlur)
        return () => window.removeEventListener('blur', onBlur)
    }, [onFrameFocus])

    if (error) {
        return (
            <div className="h-full flex items-center justify-center p-6 text-center text-sm text-gray-400" data-plugin-panel-error={pluginId}>
                {error}
            </div>
        )
    }
    if (!url) return <div className="h-full" />
    return (
        <iframe
            ref={(element) => {
                frame.current = element
                if (frameRef) frameRef.current = element
            }}
            key={url}
            src={url}
            title={`Plugin panel: ${pluginId}`}
            sandbox={PLUGIN_PANEL_SANDBOX}
            data-plugin-frame={pluginId}
            className="w-full h-full border-0 bg-[#121216]"
        />
    )
}
