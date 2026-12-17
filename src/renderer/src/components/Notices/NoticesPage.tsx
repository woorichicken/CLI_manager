import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Megaphone, Plus, X } from 'lucide-react'
import type { NoticeView, SessionFolder, Workspace } from '../../../../shared/types'
import { chatAgentOf } from '../../../../shared/conversation'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { usePageTabEscape } from '../../hooks/usePageTabEscape'
import { NoticeForm, type NoticePickSession } from './NoticeForm'
import { NoticeCard } from './NoticeCard'

interface NoticesPageProps {
    /** In front of the sessions; behind, the page reads nothing. */
    active: boolean
    workspaces: Workspace[]
    onShowSession: (sessionId: string) => void
    onClose: () => void
    onBack: () => void
}

/**
 * Session notices as a tab (decision 0025): post one, and see per notice which sessions have it — sent, waiting and
 * why, read. Main keeps and types them (NoticeStore, NoticeDelivery); this page only reads views and asks for edits.
 */
export function NoticesPage({ active, workspaces, onShowSession, onClose, onBack }: NoticesPageProps): React.ReactElement {
    const root = useRef<HTMLDivElement>(null)
    usePageTabFocus(root, active)
    usePageTabEscape(root, active, onBack)
    return (
        <div
            ref={root}
            tabIndex={-1}
            data-notices-page
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            {active && <NoticesBody workspaces={workspaces} onShowSession={onShowSession} onClose={onClose} />}
        </div>
    )
}

function NoticesBody({ workspaces, onShowSession, onClose }: Omit<NoticesPageProps, 'active' | 'onBack'>): React.ReactElement {
    const [notices, setNotices] = useState<NoticeView[] | null>(null)
    const [folders, setFolders] = useState<SessionFolder[]>([])
    const [composing, setComposing] = useState(false)

    const load = useCallback(() => {
        window.api.getNotices().then(setNotices).catch((error) => console.error('[notices] read failed', error))
    }, [])
    useEffect(() => {
        load()
        const off = window.api.onNoticesChanged(load)
        return off
    }, [load])
    // a session opened, closed or renamed changes who a notice reaches
    useEffect(load, [workspaces, load])
    useEffect(() => {
        window.api.getSessionFolders().then(setFolders).catch(() => undefined)
        return window.api.onSessionFolders(setFolders)
    }, [])

    const sessions: NoticePickSession[] = useMemo(
        () =>
            workspaces.flatMap((w) =>
                (w.sessions ?? []).map((s) => ({
                    id: s.id,
                    name: s.name,
                    workspaceName: w.name,
                    tags: s.tags ?? [],
                    agent: chatAgentOf(s.remote ? s.remote.conversation?.agent : s.cliToolName) !== null
                }))
            ),
        [workspaces]
    )

    const active = (notices ?? []).filter((n) => n.status === 'active')
    const ended = (notices ?? []).filter((n) => n.status !== 'active')

    const card = (notice: NoticeView): React.ReactElement => (
        <NoticeCard
            key={notice.id}
            notice={notice}
            onShowSession={onShowSession}
            onRelease={async (ids, text) => {
                const result = await window.api.releaseNotice(notice.id, ids, text.trim() || undefined)
                return result.ok ? null : result.message
            }}
            onRemove={async () => {
                const result = await window.api.removeNotice(notice.id)
                return result.ok ? null : result.message
            }}
        />
    )

    return (
        <>
            <div className="h-8 px-2 gap-1 flex items-center border-b border-white/10 bg-black/30 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0 flex-1 text-xs">
                    <Megaphone size={12} className="shrink-0 text-blue-300" />
                    <span className="truncate text-gray-200">Notices</span>
                </div>
                <button
                    type="button"
                    data-notice-new
                    onClick={() => setComposing(true)}
                    disabled={composing}
                    className="h-6 px-2 flex items-center gap-1 rounded text-xs text-gray-300 hover:bg-white/10 disabled:opacity-40"
                >
                    <Plus size={12} /> New notice
                </button>
                <button onClick={onClose} className="p-1 hover:bg-white/10 rounded transition-colors" title="Close tab" aria-label="Close tab">
                    <X size={12} className="text-gray-400" />
                </button>
            </div>
            <div className="flex-1 overflow-y-auto">
                <div className="mx-auto max-w-[960px] p-4 space-y-3">
                    {composing && (
                        <NoticeForm
                            sessions={sessions}
                            folders={folders}
                            onCancel={() => setComposing(false)}
                            onPost={async (draft) => {
                                const result = await window.api.createNotice(draft)
                                if (!result.ok) return result.message
                                setComposing(false)
                                load()
                                return null
                            }}
                        />
                    )}
                    {notices !== null && notices.length === 0 && !composing && (
                        <div data-notices-empty className="p-3 bg-blue-500/10 border border-blue-500/20 rounded">
                            <p className="text-xs text-blue-200">
                                <strong>Tip:</strong> A notice tells your sessions something for a while — «today, Claude runs on the work account». Each agent session gets it once, typed while it rests. New notice posts one.
                            </p>
                        </div>
                    )}
                    {active.length > 0 && <section data-notices-active className="space-y-3">{active.map(card)}</section>}
                    {ended.length > 0 && (
                        <section data-notices-ended className="space-y-3">
                            <h2 className="pt-2 text-[11px] uppercase tracking-wider text-gray-500">Ended</h2>
                            {ended.map(card)}
                        </section>
                    )}
                </div>
            </div>
        </>
    )
}
