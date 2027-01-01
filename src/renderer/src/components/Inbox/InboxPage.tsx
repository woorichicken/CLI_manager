import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type RefObject } from 'react'
import { PanelLeft } from 'lucide-react'
import type { Workspace } from '../../../../shared/types'
import type { InboxRow } from '../../../../shared/sharedInbox'
import { ownerMacName } from '../../../../shared/sharedCrons'
import { useInbox } from '../../hooks/useInbox'
import { usePageTabEscape, hasPageTabEscapeLayer } from '../../hooks/usePageTabEscape'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { useSessionRelations } from '../../hooks/useSessionRelations'
import { useAllSessionScreenStatuses } from '../../hooks/useSessionScreenStatus'
import { useBoardPeeks } from '../../hooks/useBoardPeeks'
import { useAgentPendingVersion } from '../../utils/agentSession'
import { hasPrimaryModifier } from '../../utils/platform'
import { useElementWidth } from '../SystemMonitor/useElementWidth'
import { NarrowListDrawer } from '../LoopDashboard/NarrowListDrawer'
import { SessionPeekPanel } from '../SessionPeekPanel'
import { Button } from '../ui'
import { InboxList } from './InboxList'
import { InboxBanner } from './InboxBanner'

const WAIT_FOR_SESSION_MS = 5000
const SIDE_BY_SIDE_MIN = 560

interface Opening {
    sessionId: string
    message: string
    pending: boolean
    wait?: { until: number; name: string }
}

export function useInboxOpening(workspaces: Workspace[]) {
    const [attempts, setAttempts] = useState(new Map<string, Opening>())
    const update = (id: string, value?: Opening): void => {
        setAttempts(previous => {
            const next = new Map(previous)
            if (value) next.set(id, value)
            else next.delete(id)
            return next
        })
    }
    const open = async ({ id, owner, sessionId }: InboxRow): Promise<void> => {
        if (!owner || attempts.get(id)?.pending) return
        const name = ownerMacName(owner)
        update(id, { sessionId, message: `Opening it from ${name}…`, pending: true })
        try {
            const answer = await window.api.openInboxElsewhere(owner.id, sessionId)
            if (!answer.ok) update(id, { sessionId, message: answer.message, pending: false })
            else update(id, { sessionId, message: `Opening it from ${name}…`, pending: true, wait: { name, until: Date.now() + WAIT_FOR_SESSION_MS } })
        } catch {
            update(id, { sessionId, message: `Could not reach ${name}.`, pending: false })
        }
    }
    useEffect(() => {
        const timers: number[] = []
        for (const [id, attempt] of attempts) {
            if (workspaces.some(w => w.sessions?.some(s => s.id === attempt.sessionId))) update(id)
            else if (attempt.wait) {
                const { until, name } = attempt.wait
                timers.push(window.setTimeout(() => update(id, {
                    sessionId: attempt.sessionId, pending: false, message: `Its session did not come up here. Open it on ${name}.`
                }), Math.max(0, until - Date.now())))
            }
        }
        return () => timers.forEach(timer => window.clearTimeout(timer))
    }, [attempts, workspaces])
    return { open, attempts }
}

interface InboxProps extends Pick<ComponentProps<typeof SessionPeekPanel>, 'fontSize' | 'preferences' | 'onGoToSession' | 'onRename' | 'onSessionLink'> {
    active: boolean
    workspaces: Workspace[]
    linkSchemes?: string[]
    opening: ReturnType<typeof useInboxOpening>
    onBack: () => void
}

export function InboxPage({ active, onBack, ...props }: InboxProps) {
    const root = useRef<HTMLDivElement>(null)
    const selection = useRef<{ id?: string; order: string[] }>({ order: [] })
    usePageTabFocus(root, active)
    usePageTabEscape(root, active, onBack, true)
    return (
        <div ref={root} tabIndex={-1} data-inbox-page data-active={active || undefined} aria-hidden={!active}
            onKeyDownCapture={e => {
                if ((e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) && (e.key === 'Escape' || e.key === 'Enter')) e.stopPropagation()
            }}
            className={`absolute inset-0 z-[60] flex overflow-hidden bg-ds-page text-ds-ink outline-none ${active ? '' : 'invisible pointer-events-none'}`}>
            {active && <InboxBody {...props} selection={selection} />}
        </div>
    )
}

interface BodyProps extends Omit<InboxProps, 'active' | 'onBack'> {
    selection: RefObject<{ id?: string; order: string[] }>
}

function InboxBody({ workspaces, opening, linkSchemes, selection, ...panel }: BodyProps) {
    const requests = useInbox()
    const [root, width] = useElementWidth<HTMLDivElement>()
    const [picked, setPicked] = useState(selection.current.id)
    const [editing, setEditing] = useState<string>()
    const [query, setQuery] = useState('')
    const [drawer, setDrawer] = useState(false)
    const find = useRef<HTMLInputElement>(null)
    const toggle = useRef<HTMLButtonElement>(null)
    const narrow = width > 0 && (width < SIDE_BY_SIDE_MIN || window.innerWidth <= 640)
    const sessions = new Map(workspaces.flatMap(w => (w.sessions ?? []).map(s => [s.id, s] as const)))
    const ordered = [...requests.filter(r => !r.readAt), ...requests.filter(r => r.readAt)]
    const previous = selection.current.order
    const index = picked ? previous.indexOf(picked) : -1
    const byId = new Map(ordered.map(r => [r.id, r]))
    const neighbor = () => [...previous.slice(index + 1), ...previous.slice(0, index).reverse()].find(id => byId.has(id))
    const selected = byId.get(picked ?? '') ?? byId.get(neighbor() ?? '') ?? ordered[0]
    const session = selected && sessions.get(selected.sessionId)
    useAgentPendingVersion()
    const relations = useSessionRelations()
    const { statuses } = useAllSessionScreenStatuses()
    const peeks = useBoardPeeks(session ? [session.id] : [], !!session)
    const peek = session && peeks.get(session.id)
    const fork = session && relations.find(r => !r.dismissed && r.kind === 'opened' && r.anchor && r.to === session.id)
    useLayoutEffect(() => {
        selection.current = { id: selected?.id, order: ordered.map(r => r.id) }
        if (selected?.id !== picked) {
            setPicked(selected?.id)
            setEditing(undefined)
        }
    }, [requests, selected?.id, picked, selection])
    useEffect(() => {
        if (!narrow) setDrawer(false)
    }, [narrow])
    const focusList = (): void => {
        if (narrow) setDrawer(true)
        else {
            const current = root.current?.querySelector<HTMLElement>('[data-inbox-request][aria-pressed="true"]')
            const first = root.current?.querySelector<HTMLElement>('[data-inbox-request]')
            ;(current ?? find.current ?? first ?? root.current)?.focus()
        }
    }
    const pick = (id: string, resume = false): void => {
        setPicked(id)
        setEditing(resume ? id : undefined)
        setDrawer(false)
        if (narrow && !resume) requestAnimationFrame(() => toggle.current?.focus())
    }
    useEffect(() => {
        const key = (e: KeyboardEvent): void => {
            const target = e.target as HTMLElement | null
            const page = root.current
            if (!page || e.defaultPrevented || e.isComposing || e.keyCode === 229 || target?.closest?.('[data-session-peek]')) return
            if (target && target !== document.body && !page.parentElement?.contains(target)) return
            if (!drawer && hasPageTabEscapeLayer(page)) return
            if ((target === page.parentElement || target === page) && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault()
                focusList()
                return
            }
            if (e.code === 'KeyF' && hasPrimaryModifier(e) && !e.altKey && !e.shiftKey && (requests.length >= 9 || query)) {
                e.preventDefault()
                const focus = () => { find.current?.focus(); find.current?.select() }
                if (narrow && !drawer) {
                    setDrawer(true)
                    requestAnimationFrame(focus)
                } else focus()
            }
            if (e.key === 'Escape' && query && !target?.closest?.('[data-testid="inbox-reply"]')) {
                e.preventDefault()
                setQuery('')
                find.current?.focus()
            }
        }
        window.addEventListener('keydown', key, true)
        return () => window.removeEventListener('keydown', key, true)
    }, [root, narrow, drawer, requests.length, query])

    const list = <InboxList requests={requests} sessions={sessions} picked={selected?.id} pick={pick}
        find={find} query={query} setQuery={setQuery} />
    const closeReply = (): void => {
        setEditing(undefined)
        focusList()
    }
    return (
        <div ref={root} tabIndex={-1} data-testid="inbox-page" className="relative flex flex-1 min-w-0 outline-none">
            {narrow ? (
                <NarrowListDrawer kind="inbox" label="Inbox requests" open={drawer}
                    onClose={() => { setDrawer(false); toggle.current?.focus() }}>{list}</NarrowListDrawer>
            ) : (
                <div className="flex w-[37%] min-w-[224px] max-w-[332px] flex-col border-r border-ds-line">{list}</div>
            )}
            <div className={`flex min-w-0 flex-1 flex-col gap-2 ${narrow ? 'p-1' : 'p-3'}`} inert={narrow && drawer}>
                {narrow && <Button ref={toggle} className="self-start" data-testid="inbox-show-list" aria-expanded={drawer}
                    onClick={() => setDrawer(true)}><PanelLeft aria-hidden /> Requests ({requests.length})</Button>}
                {selected && <InboxBanner key={selected.id} request={selected} session={session} linkSchemes={linkSchemes}
                    editing={editing === selected.id} onClose={closeReply} attempt={opening.attempts.get(selected.id)}
                    open={() => void opening.open(selected)} />}
                {session && (
                    <div className="session-peek-row min-h-0 flex-1">
                        <SessionPeekPanel {...panel} fill session={session} onClose={focusList} forkedAt={fork?.at}
                            state={statuses.get(session.id)?.state ?? (peek?.awaitingInput ? 'waiting' : peek?.state === 'busy' ? 'working' : 'idle')}
                            exited={peek?.state === 'exited'} lastOutputAt={peek?.lastOutputAt} />
                    </div>
                )}
                {!selected && narrow && <p className="text-ds-control text-ds-ink-2">No requests. An agent that needs you — a sign-in, a review, a decision — sends its request here. A session that asks on its own screen waits under Work.</p>}
            </div>
        </div>
    )
}
