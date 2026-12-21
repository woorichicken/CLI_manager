import { useEffect, useRef, useState } from 'react'
import { Copy, Plus, X } from 'lucide-react'
import type { PluginFeedbackItem, PluginFeedbackStatus } from '../../../../shared/plugins'
import { lastActivityWords } from '../../utils/sessionPeek'
import { CopyNotice, useCopyWithNotice } from '../Sidebar/CopyNotice'
import type { PluginFeedbackController } from './usePluginFeedback'

const DELETE_CONFIRM_MS = 3_000
const CLOCK_MS = 30_000

const STATUS: Record<PluginFeedbackStatus, { label: string; className: string }> = {
    open: { label: 'Open', className: 'bg-amber-500 text-black' },
    working: { label: 'Agent working', className: 'bg-blue-500/90 text-white' },
    done: { label: 'Done', className: 'bg-emerald-600/80 text-white' }
}

/** One note as an agent can be handed it: what was written, where it points, and the ids the API takes. */
export function feedbackCopyText(item: Pick<PluginFeedbackItem, 'id' | 'pluginId' | 'text' | 'target'>): string {
    return [item.text, item.target.selector ? `Selector: ${item.target.selector}` : null, `Plugin feedback: ${item.pluginId}/${item.id}`]
        .filter((line): line is string => line !== null)
        .join('\n')
}

export function PluginFeedbackList({ feedback, pluginId }: { feedback: PluginFeedbackController; pluginId: string }) {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), CLOCK_MS)
        return () => clearInterval(timer)
    }, [])
    const done = feedback.items.filter((item) => item.status === 'done').length
    const { notice, copy } = useCopyWithNotice()

    return (
        <aside
            data-plugin-feedback-list={pluginId}
            aria-label={`Feedback · ${feedback.name}`}
            className="absolute top-0 right-0 bottom-0 z-[6] w-[380px] max-w-full flex flex-col border-l border-white/10 bg-[#161a24] shadow-2xl"
            onKeyDown={(event) => {
                if (event.key === 'Escape' && !(event.target instanceof HTMLInputElement)) {
                    event.stopPropagation()
                    feedback.setListOpen(false)
                }
            }}
        >
            <div className="h-10 px-3 flex items-center gap-2 border-b border-white/10 shrink-0">
                <span className="flex-1 min-w-0 truncate text-sm font-semibold text-gray-100">Feedback · {feedback.name}</span>
                <button
                    type="button"
                    data-testid="plugin-feedback-list-close"
                    onClick={() => feedback.setListOpen(false)}
                    className="p-1 rounded text-gray-400 hover:text-white hover:bg-white/10"
                    title="Close"
                >
                    <X size={14} />
                </button>
            </div>
            <div className="px-3 py-2 flex items-center gap-2 shrink-0">
                <span data-feedback-count="open" className={`px-2.5 py-0.5 rounded-full text-xs ${feedback.openCount > 0 ? 'bg-blue-600 text-white' : 'bg-white/10 text-gray-300'}`}>
                    Open {feedback.openCount}
                </span>
                <span data-feedback-count="done" className="px-2.5 py-0.5 rounded-full text-xs bg-white/10 text-gray-300">
                    Done {done}
                </span>
                <span className="flex-1" />
                <button
                    type="button"
                    data-testid="plugin-feedback-pick"
                    onClick={feedback.startPick}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-md text-xs bg-white/10 text-gray-100 hover:bg-white/15"
                >
                    <Plus size={12} /> Pick a spot
                </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 flex flex-col gap-2">
                {feedback.items.length === 0 && <p className="text-xs text-gray-400 py-4 text-center">Nothing yet — pick a spot in the panel and write one line.</p>}
                {feedback.items.map((item) => (
                    <FeedbackRow key={item.id} item={item} feedback={feedback} pluginId={pluginId} now={now} onCopy={() => void copy(feedbackCopyText(item), 'feedback')} />
                ))}
            </div>
            <div className="px-3 py-2 border-t border-white/10 text-[11px] leading-snug text-gray-400 shrink-0">
                Kept on this Mac · agents read and mark Done with /v1/plugins/{pluginId}/feedback
            </div>
            <CopyNotice notice={notice} />
        </aside>
    )
}

function FeedbackRow({ item, feedback, pluginId, now, onCopy }: { item: PluginFeedbackItem; feedback: PluginFeedbackController; pluginId: string; now: number; onCopy: () => void }) {
    const [editing, setEditing] = useState(false)
    const [draft, setDraft] = useState(item.text)
    const [confirm, setConfirm] = useState(false)
    const [problem, setProblem] = useState<string | null>(null)
    const input = useRef<HTMLInputElement>(null)
    const status = STATUS[item.status]

    useEffect(() => {
        if (editing) input.current?.focus()
    }, [editing])
    useEffect(() => {
        if (!confirm) return
        const timer = setTimeout(() => setConfirm(false), DELETE_CONFIRM_MS)
        return () => clearTimeout(timer)
    }, [confirm])

    const settle = async (run: () => Promise<{ status: string; message?: string }>): Promise<void> => {
        const result = await run()
        setProblem(result.status === 'ok' ? null : (result.message ?? 'Failed'))
        await feedback.refresh()
    }
    const saveEdit = async (): Promise<void> => {
        if (!draft.trim()) return
        setEditing(false)
        if (draft.trim() !== item.text) await settle(() => window.api.editPluginFeedback(pluginId, item.id, draft))
    }
    const remove = (): void => {
        if (!confirm) {
            setConfirm(true)
            return
        }
        void settle(() => window.api.deletePluginFeedback(pluginId, item.id))
    }
    const note = item.status === 'working' && item.working
        ? `${item.working.by} · picked up ${lastActivityWords(item.working.at, now)}`
        : item.status === 'done' && item.done
          ? `${item.done.by} · ${item.done.note}`
          : null

    return (
        <div data-plugin-feedback-row={item.id} data-status={item.status} className="rounded-lg border border-white/10 bg-white/[0.03] p-3 flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
                <span className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${status.className}`}>{status.label}</span>
                <span className="flex-1" />
                <span className="text-[11px] text-gray-400">{lastActivityWords(item.createdAt, now)}</span>
            </div>
            {editing ? (
                <input
                    ref={input}
                    data-testid="plugin-feedback-edit-input"
                    value={draft}
                    maxLength={1000}
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={() => void saveEdit()}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                            event.preventDefault()
                            void saveEdit()
                        } else if (event.key === 'Escape') {
                            event.preventDefault()
                            event.stopPropagation()
                            setDraft(item.text)
                            setEditing(false)
                        }
                    }}
                    className="w-full rounded-md border border-blue-500 bg-black/30 px-2 py-1 text-sm text-gray-100 outline-none"
                />
            ) : (
                <p className={`text-sm whitespace-pre-wrap break-words ${item.status === 'done' ? 'text-gray-300' : 'text-gray-100'}`}>{item.text}</p>
            )}
            {item.target.selector && <code className="text-[11px] text-gray-400 font-mono truncate" title={item.target.text}>{item.target.selector}</code>}
            {note && (
                <p data-feedback-note className="text-xs text-emerald-300 break-words">
                    ↳ {note}
                </p>
            )}
            {problem && <p className="text-[11px] text-red-400">{problem}</p>}
            <div className="flex items-center gap-3 text-xs">
                <button type="button" data-testid="plugin-feedback-show" onClick={() => feedback.showSpot(item)} className="text-blue-400 hover:text-blue-300">
                    Show spot
                </button>
                {item.status === 'done' ? (
                    <button type="button" data-testid="plugin-feedback-reopen" onClick={() => void settle(() => window.api.reopenPluginFeedback(pluginId, item.id))} className="text-blue-400 hover:text-blue-300">
                        Reopen
                    </button>
                ) : (
                    <button
                        type="button"
                        data-testid="plugin-feedback-edit"
                        onClick={() => {
                            setDraft(item.text)
                            setEditing(true)
                        }}
                        className="text-blue-400 hover:text-blue-300"
                    >
                        Edit
                    </button>
                )}
                <button
                    type="button"
                    data-testid="plugin-feedback-delete"
                    data-state={confirm ? 'confirm' : undefined}
                    onClick={remove}
                    className={confirm ? 'text-red-400 font-medium' : 'text-red-300/80 hover:text-red-300'}
                    title={confirm ? 'Click again to delete' : 'Delete'}
                >
                    {confirm ? 'Delete?' : 'Delete'}
                </button>
                <span className="flex-1" />
                <button type="button" data-testid="plugin-feedback-copy" onClick={onCopy} className="flex items-center gap-1 text-gray-300 hover:text-white" title="Copy the note, its selector and its ids">
                    <Copy size={12} /> Copy
                </button>
            </div>
        </div>
    )
}
