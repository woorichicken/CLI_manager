import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { MessageSquare } from 'lucide-react'
import { PLUGIN_FEEDBACK_LOG_LINES } from '../../../../shared/plugins'
import { PluginFeedbackList } from './PluginFeedbackList'
import type { PluginFeedbackController, SpotRect } from './usePluginFeedback'

const SHEET_WIDTH = 340
const SHEET_GAP = 8
const SHEET_HEIGHT_GUESS = 190

/** The header's feedback button (Reload's left): the open count as a badge; hidden when feedback is off for the plugin. */
export function PluginFeedbackButton({ feedback, testId, size }: { feedback: PluginFeedbackController; testId: string; size: number }) {
    if (!feedback.enabled) return null
    const on = feedback.listOpen || feedback.mode !== 'idle'
    const title = feedback.mode === 'picking' ? 'Cancel picking (Esc)' : feedback.items.length === 0 ? 'Feedback — pick a spot in the panel and write one line' : 'Feedback — what you left for this plugin'
    return (
        <button
            type="button"
            data-testid={testId}
            aria-pressed={on}
            onClick={(event) => {
                event.stopPropagation()
                feedback.pressButton()
            }}
            className={`relative p-1 shrink-0 rounded transition-colors ${on ? 'bg-white/10 text-white' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
            title={title}
        >
            <MessageSquare size={size} />
            {feedback.openCount > 0 && (
                <span
                    data-feedback-badge
                    className="absolute -top-1 -right-1.5 min-w-[15px] h-[15px] px-1 rounded-full bg-amber-500 text-[10px] leading-[15px] font-semibold text-black text-center"
                >
                    {feedback.openCount}
                </span>
            )}
        </button>
    )
}

const boxStyle = (rect: SpotRect): CSSProperties => ({ left: rect.x, top: rect.y, width: rect.width, height: rect.height })

/**
 * Drawn over the panel's frame, in the window (the frame is never touched): the hover box while picking, the picked
 * spot, the one-line sheet under it, and the list on the right.
 */
export function PluginFeedbackLayer({ feedback, pluginId }: { feedback: PluginFeedbackController; pluginId: string }) {
    const { mode, hover, spot, flash } = feedback
    return (
        <>
            {mode === 'picking' && (
                <div data-plugin-feedback-picking={pluginId} className="absolute inset-x-0 top-0 z-[5] pointer-events-none flex justify-center">
                    <div className="mt-2 px-2.5 py-1 rounded-md bg-blue-600/90 text-white text-xs shadow-lg">Click a spot in the panel · Esc to cancel</div>
                </div>
            )}
            {mode === 'picking' && hover && (
                <div data-plugin-feedback-hover className="absolute z-[4] pointer-events-none border-2 border-blue-400/80 bg-blue-400/10 rounded-sm" style={boxStyle(hover)} />
            )}
            {mode === 'sheet' && spot && (
                <div data-plugin-feedback-spot className="absolute z-[4] pointer-events-none border-2 border-blue-500 bg-blue-500/10 rounded-sm" style={boxStyle(spot.rect)} />
            )}
            {mode !== 'sheet' && flash && (
                <div data-plugin-feedback-spot className="absolute z-[4] pointer-events-none border-2 border-blue-500 bg-blue-500/10 rounded-sm" style={boxStyle(flash)} />
            )}
            {mode === 'sheet' && spot && <FeedbackSheet feedback={feedback} pluginId={pluginId} />}
            {feedback.listOpen && <PluginFeedbackList feedback={feedback} pluginId={pluginId} />}
        </>
    )
}

function FeedbackSheet({ feedback, pluginId }: { feedback: PluginFeedbackController; pluginId: string }) {
    const spot = feedback.spot!
    const [text, setText] = useState('')
    const [busy, setBusy] = useState(false)
    const input = useRef<HTMLInputElement>(null)
    const host = feedback.hostRef.current
    const width = host?.clientWidth ?? 800
    const height = host?.clientHeight ?? 600
    const left = Math.max(SHEET_GAP, Math.min(spot.rect.x, width - SHEET_WIDTH - SHEET_GAP))
    const below = spot.rect.y + spot.rect.height + SHEET_GAP
    const top = below + SHEET_HEIGHT_GUESS <= height ? below : Math.max(SHEET_GAP, spot.rect.y - SHEET_HEIGHT_GUESS - SHEET_GAP)

    useEffect(() => {
        input.current?.focus()
    }, [])

    const save = async (): Promise<void> => {
        if (!text.trim() || busy) return
        setBusy(true)
        const ok = await feedback.save(text)
        if (!ok) setBusy(false)
    }

    return (
        <div
            role="dialog"
            aria-label="Leave feedback"
            data-plugin-feedback-sheet
            className="absolute z-[6] rounded-lg border border-white/15 bg-[#1e2230] shadow-2xl p-3 flex flex-col gap-2"
            style={{ left, top, width: SHEET_WIDTH }}
            onKeyDown={(event) => {
                if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    feedback.cancel()
                }
            }}
        >
            <div className="text-xs text-gray-400 truncate" title={spot.text || spot.selector}>
                {feedback.name} · {spot.selector || 'the panel'}
            </div>
            <input
                ref={input}
                data-testid="plugin-feedback-input"
                value={text}
                maxLength={1000}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        void save()
                    }
                }}
                placeholder="What should change here?"
                className="w-full rounded-md border border-white/15 bg-black/30 px-2.5 py-1.5 text-sm text-gray-100 outline-none focus:border-blue-500"
            />
            <div className="text-[11px] leading-snug text-gray-400">
                Saved with the last {PLUGIN_FEEDBACK_LOG_LINES} log lines · read by agents at /v1/plugins/{pluginId}/feedback
            </div>
            {feedback.error && <div className="text-[11px] text-red-400">{feedback.error}</div>}
            <div className="flex justify-end gap-2">
                <button type="button" data-testid="plugin-feedback-cancel" onClick={feedback.cancel} className="px-2.5 py-1 rounded-md text-xs text-gray-300 hover:bg-white/10">
                    Cancel
                </button>
                <button
                    type="button"
                    data-testid="plugin-feedback-save"
                    disabled={!text.trim() || busy}
                    onClick={() => void save()}
                    className="px-3 py-1 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-40"
                >
                    Save
                </button>
            </div>
        </div>
    )
}
