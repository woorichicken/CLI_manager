import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PanelLeft, Plus } from 'lucide-react'
import type { NoticeView, SessionFolder, Workspace } from '../../../../shared/types'
import { chatAgentOf } from '../../../../shared/conversation'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { usePageTabEscape } from '../../hooks/usePageTabEscape'
import { NoticeForm, type NoticePickSession } from './NoticeForm'
import { computeLoopLayout } from '../LoopDashboard/loopLayout'
import { NarrowListDrawer } from '../LoopDashboard/NarrowListDrawer'
import { noticeParts, needsCheck, noticeStatusLabel, waitingForNotice } from './noticeFormat'
import { formatAgo } from '../../utils/board'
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
    const [showNew, setShowNew] = useState(false)
    const [picked, setPicked] = useState<string | null>(null)
    const [width, setWidth] = useState(0)
    const [drawer, setDrawer] = useState(false)
    const container = useRef<HTMLDivElement>(null)
    const toggle = useRef<HTMLButtonElement>(null)
    const layout = computeLoopLayout(width)
    const collapsed = layout.mode === 'collapsed'
    useEffect(() => {
        const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
        if (container.current) observer.observe(container.current)
        return () => observer.disconnect()
    }, [])
    useEffect(() => {
        if (!inFront || !collapsed) setDrawer(false)
    }, [inFront, collapsed])
    const [macs, setMacs] = useState<Array<{ id: string; name: string }>>([])
    const [grouped, setGrouped] = useState(false)

    const visible = useRef(inFront)
    visible.current = inFront
    const request = useRef(0)
    const posted = useRef<{ previousIds: Set<string>; text: string } | null>(null)
    const load = useCallback(() => {
        if (!visible.current) return
        const seq = ++request.current
        window.api.getNotices().then(rows => {
            if (seq !== request.current) return
            const pending = posted.current
            if (pending) {
                const created = rows.find(n => !pending.previousIds.has(n.id) && !n.from && n.client === 'app' && n.text === pending.text)
                if (created) {
                    posted.current = null
                    setPicked(created.id)
                }
            }
            setNotices(rows)
        }).catch((error) => console.error('[notices] read failed', error))
    }, [])
    useEffect(() => {
        if (!inFront) return undefined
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
        if (!inFront) return undefined
        window.api.getSessionFolders().then(setFolders).catch(() => undefined)
        return window.api.onSessionFolders(setFolders)
    }, [inFront])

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

    const ordered = [...active, ...ended]
    const previous = useRef<string[]>([])
    const index = previous.current.indexOf(picked ?? '')
    const selected = ordered.find(n => n.id === picked) ?? ordered[Math.max(0, Math.min(index, ordered.length - 1))]
    useEffect(() => {
        previous.current = ordered.map(n => n.id)
        setPicked(selected?.id ?? null)
    }, [notices, selected?.id])

    const choose = (id: string | null): void => {
        posted.current = null
        if (id === null) setComposing(true)
        else setPicked(id)
        setShowNew(id === null)
        setDrawer(false)
    }
    const cancel = (): void => {
        setComposing(false)
        setShowNew(false)
    }

    const card = (notice: NoticeView): React.ReactElement => (
        <NoticeCard
            key={notice.id}
            selected={!showNew && selected?.id === notice.id}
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
                if (result.ok) load()
                return result.ok ? null : result.message
            }}
        />
    )

    const group = (items: NoticeView[], label: string): React.ReactElement | null => !items.length ? null : (
        <section data-notices-active={label === 'Active' || undefined} data-notices-ended={label === 'Ended' || undefined}>
            <h2 className="px-4 pt-2.5 pb-1.5 text-[11px] uppercase tracking-wide text-gray-500">{label}</h2>
            {items.map(notice => {
                const { title } = noticeParts(notice.text)
                const chosen = !showNew && selected?.id === notice.id
                const waiting = notice.status === 'active' ? notice.sessions.filter(waitingForNotice).length : 0
                const toCheck = notice.status === 'active' ? notice.sessions.filter(needsCheck).length : 0
                return (
                    <button key={notice.id} data-notice-row={notice.id} type="button" aria-pressed={chosen} title={title}
                        onClick={() => choose(notice.id)}
                        className={`block mx-1.5 w-[calc(100%-12px)] rounded-md px-2.5 py-2 text-left ${chosen ? 'bg-blue-500/20 text-white' : 'hover:bg-white/5 ' + (notice.status === 'active' ? 'text-gray-200' : 'text-gray-400')}`}>
                        <span className="block truncate text-sm font-medium">{title}</span>
                        <span className="mt-0.5 flex justify-between gap-1 text-[11px] text-gray-400">
                            <span className="truncate">{noticeStatusLabel(notice)}</span>
                            {waiting ? <span className="shrink-0 text-amber-300">{waiting} not delivered</span>
                                : toCheck ? <span className="shrink-0 text-amber-300">{toCheck} to check</span>
                                : <span>{formatAgo(notice.createdAt, Date.now())}</span>}
                        </span>
                    </button>
                )
            })}
        </section>
    )

    const list = (
        <>
            <div className="flex items-center justify-between px-3 py-2 border-b border-white/5 text-xs text-gray-400">
                <span>{active.length} active</span>
                <button type="button" data-notice-new aria-label="New notice" onClick={() => choose(null)}
                    className="flex items-center gap-1 text-purple-300 hover:text-purple-200">
                    <Plus size={12} /> {composing ? 'Draft' : 'New'}
                </button>
            </div>
            <div className="flex-1 overflow-y-auto">
                {group(active, 'Active')}
                {group(ended, 'Ended')}
            </div>
        </>
    )
    return (
        <div ref={container} className="relative flex flex-1 min-h-0">
            {!collapsed && <div data-notice-list className="flex flex-col shrink-0 border-r border-white/10 bg-black/30" style={{ width: layout.listWidth }}>{list}</div>}
            <NarrowListDrawer open={inFront && collapsed && drawer} label="Notices" kind="notice" onClose={() => {
                setDrawer(false)
                window.requestAnimationFrame(() => toggle.current?.focus())
            }}>{list}</NarrowListDrawer>
            <div className="flex min-w-0 flex-1 flex-col" inert={collapsed && drawer}>
                {collapsed && <button ref={toggle} type="button" data-notice-list-toggle aria-expanded={drawer}
                    className="flex items-center gap-2 p-2 text-xs text-gray-300 border-b border-white/5" onClick={() => setDrawer(true)}>
                    <PanelLeft size={13} /> Notices ({ordered.length})
                </button>}
                <div className="min-h-0 flex-1 overflow-y-auto px-5 py-[18px]">
                    {composing && <div hidden={!showNew}>
                        <OpenNoticeForm onForm={onForm} sessions={sessions} folders={folders} macs={macs} grouped={grouped}
                            onCancel={cancel} onPost={async (draft) => {
                                const result = await window.api.createNotice(draft)
                                if (!result.ok) return result.message
                                posted.current = {
                                    previousIds: new Set(ordered.map(n => n.id)),
                                    text: draft.text.trim().replace(/^[ \t]+$/gm, '')
                                }
                                cancel()
                                load()
                                return null
                            }} />
                    </div>}
                    {notices !== null && notices.length === 0 && !composing && (
                        <div data-notices-empty className="p-3 bg-blue-500/10 border border-blue-500/20 rounded">
                            <p className="text-xs text-blue-200">
                                <strong>Tip:</strong> A notice tells your sessions something for a while — «today, Claude runs on the work account». Each agent session gets it once, typed while it rests. New notice posts one.
                            </p>
                        </div>
                    )}
                    {ordered.map(card)}
                </div>
            </div>
        </div>
    )
}
