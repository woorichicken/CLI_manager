import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import type { NoticeView, SessionFolder, Workspace } from '../../../../shared/types'
import { chatAgentOf } from '../../../../shared/conversation'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { usePageTabEscape } from '../../hooks/usePageTabEscape'
import { NoticeForm, type NoticePickSession } from './NoticeForm'
import { NoticeCard } from './NoticeCard'

/** How the other Macs' sessions stand is asked again this often while the page is in front. */
const OTHER_MACS_REFRESH_MS = 10_000

interface NoticesPageProps {
    /** In front of the sessions; behind, the page reads nothing. */
    active: boolean
    workspaces: Workspace[]
    onShowSession: (sessionId: string) => void
    onBack: () => void
}

/**
 * Session notices as a tab (decision 0025): post one, and see per notice which sessions have it — sent, waiting and
 * why, read. Main keeps and types them (NoticeStore, NoticeDelivery); this page only reads views and asks for edits.
 */
export function NoticesPage({ active, workspaces, onShowSession, onBack }: NoticesPageProps): React.ReactElement {
    const root = useRef<HTMLDivElement>(null)
    usePageTabFocus(root, active)
    usePageTabEscape(root, active, onBack)
    const [openForms, setOpenForms] = useState(0)
    const countForm = useCallback((by: 1 | -1) => setOpenForms((count) => count + by), [])
    return (
        <div
            ref={root}
            tabIndex={-1}
            data-notices-page
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            {(active || openForms > 0) && <NoticesBody active={active} workspaces={workspaces} onShowSession={onShowSession} onForm={countForm} />}
        </div>
    )
}

type OnForm = (by: 1 | -1) => void

/** While a form is open the page stays mounted behind the sessions too: what is typed in it is nowhere else. */
function OpenNoticeForm({ onForm, ...form }: React.ComponentProps<typeof NoticeForm> & { onForm: OnForm }): React.ReactElement {
    useEffect(() => {
        onForm(1)
        return () => onForm(-1)
    }, [onForm])
    return <NoticeForm {...form} />
}

/** Behind (`active` off, a form open) it reads nothing. */
function NoticesBody({ active: inFront, workspaces, onShowSession, onForm }: Omit<NoticesPageProps, 'onBack'> & { onForm: OnForm }): React.ReactElement {
    const [notices, setNotices] = useState<NoticeView[] | null>(null)
    const [folders, setFolders] = useState<SessionFolder[]>([])
    const [composing, setComposing] = useState(false)
    const [macs, setMacs] = useState<Array<{ id: string; name: string }>>([])
    const [grouped, setGrouped] = useState(false)

    const load = useCallback(() => {
        window.api.getNotices().then(setNotices).catch((error) => console.error('[notices] read failed', error))
    }, [])
    useEffect(() => {
        if (!inFront) return undefined
        load()
        const off = window.api.onNoticesChanged(load)
        return off
    }, [inFront, load])
    useEffect(() => {
        if (!inFront) return
        window.api.getNoticeMacs().then(setMacs).catch(() => undefined)
        window.api.getMacGroup().then((group) => setGrouped(group.macs !== null)).catch(() => undefined)
    }, [inFront, composing])
    const elsewhere = (notices ?? []).some((notice) => notice.macs.length > 0)
    useEffect(() => {
        if (!inFront || !elsewhere) return undefined
        const timer = setInterval(load, OTHER_MACS_REFRESH_MS)
        return () => clearInterval(timer)
    }, [inFront, elsewhere, load])
    // a session opened, closed or renamed changes who a notice reaches
    useEffect(() => {
        if (inFront) load()
    }, [inFront, workspaces, load])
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
            editForm={(close) => (
                <OpenNoticeForm
                    onForm={onForm}
                    editing={notice}
                    sessions={sessions}
                    folders={folders}
                    macs={macs}
                    grouped={grouped}
                    onCancel={close}
                    onPost={async () => null}
                    onSave={async (changes) => {
                        const result = await window.api.updateNotice(notice.id, changes)
                        if (!result.ok) return result.message
                        close()
                        load()
                        return null
                    }}
                />
            )}
            onForm={onForm}
            onShowSession={onShowSession}
            onRelease={async (ids, text) => {
                const result = await window.api.releaseNotice(notice.id, ids, text.trim() || undefined)
                return result.ok ? null : result.message
            }}
            onStopHere={async () => {
                const result = await window.api.stopNoticeHere(notice.id)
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
            <div className="shrink-0 px-4 pt-3">
                <div className="mx-auto max-w-[960px] flex justify-end">
                    <button
                        type="button"
                        data-notice-new
                        onClick={() => setComposing(true)}
                        disabled={composing}
                        className="h-6 px-2 flex items-center gap-1 rounded text-xs text-gray-300 hover:bg-white/10 disabled:opacity-40"
                    >
                        <Plus size={12} /> New notice
                    </button>
                </div>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className="mx-auto max-w-[960px] px-4 pb-4 pt-2 space-y-3">
                    {composing && (
                        <OpenNoticeForm
                            onForm={onForm}
                            sessions={sessions}
                            folders={folders}
                            macs={macs}
                            grouped={grouped}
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
