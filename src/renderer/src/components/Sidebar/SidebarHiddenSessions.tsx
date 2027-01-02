import { useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { ChevronDown, ChevronRight, Eye, EyeOff } from 'lucide-react'
import type { ClosedHereSession, TerminalSession, Workspace } from '../../../../shared/types'
import { useScreenStatusCounts, useSessionScreenStatus } from '../../hooks/useSessionScreenStatus'
import type { SessionEntry } from '../../utils/sessionNavigation'
import type { HiddenSessionGroup } from '../../utils/hiddenSessions'
import { SCREEN_STATUS_COLORS } from './SessionItem'
import { FindField, ListRow } from '../ui'

const EXPANDED_STORAGE_KEY = 'sidebar-hidden-expanded'
const FIND_THRESHOLD = 9

export function SidebarClosedHere({ onShow }: { onShow: (id: string) => void }) {
    const [sessions, setSessions] = useState<ClosedHereSession[]>([])
    const [expanded, setExpanded] = useState(false)
    const [query, setQuery] = useState('')
    const [searchFocused, setSearchFocused] = useState(false)
    useEffect(() => {
        let revision = 0
        const refresh = async () => {
            const requested = ++revision
            const rows = await window.api.getClosedHereSessions().catch(() => [])
            if (revision === requested) setSessions(rows)
        }
        const stop = window.api.onClosedHereChanged(refresh)
        void refresh()
        return stop
    }, [])

    if (!sessions.length && !searchFocused) return null
    const term = query.trim().toLowerCase()
    const found = term ? sessions.filter(({ name, host }) => `${name} ${host}`.toLowerCase().includes(term)) : sessions
    return (
        <div data-testid="sidebar-closed-here">
            <div className="flex items-center gap-1.5 px-2 py-1 text-ds-meta text-gray-500">
                <span>{sessions.length} removed here —</span>
                <button type="button" data-testid="sidebar-closed-here-toggle" aria-expanded={expanded}
                    title="Sessions removed from this list that are still running"
                    className="text-gray-300 hover:text-white underline-offset-2 hover:underline"
                    onClick={() => { setExpanded(!expanded); setQuery('') }}>
                    {expanded ? 'Hide' : 'Show'}
                </button>
            </div>
            {expanded && (sessions.length >= FIND_THRESHOLD || query || searchFocused) && (
                <FindField label="Find session or Mac" value={query} onChange={setQuery} matches={found.length} total={sessions.length}
                    onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)} />
            )}
            {expanded && found.map(({ id, name, host }) => (
                <div key={id} data-closed-here={id}>
                    <ListRow selected={false} aria-pressed={undefined} aria-label={`Show ${name} on ${host} again`}
                        title={`${name} — ${host}`} data-testid="sidebar-closed-here-show" onClick={() => onShow(id)}
                        secondary={<><span className="truncate">{host}</span><span className="shrink-0 text-gray-300">Show</span></>}>
                        {name}
                    </ListRow>
                </div>
            ))}
        </div>
    )
}

function readSavedExpanded(): boolean {
    try {
        return localStorage.getItem(EXPANDED_STORAGE_KEY) === 'true'
    } catch {
        return false
    }
}

interface SidebarHiddenSessionsProps {
    groups: HiddenSessionGroup[]
    activeSessionId?: string
    fontSize?: number
    onSelect: (workspace: Workspace, session: TerminalSession) => void
    onShowAgain: (sessionIds: string[]) => void
    onSessionContextMenu: (event: ReactMouseEvent, workspaceId: string, sessionId: string) => void
}

/** «Hidden (N)» under the session list (6781dcc3): the sessions a person hid, and the way to bring them back. */
export function SidebarHiddenSessions({ groups, activeSessionId, fontSize, onSelect, onShowAgain, onSessionContextMenu }: SidebarHiddenSessionsProps) {
    const [expanded, setExpanded] = useState(readSavedExpanded)
    const ids = useMemo(() => groups.flatMap((group) => group.entries.map((entry) => entry.session.id)), [groups])
    const { waiting, error } = useScreenStatusCounts(ids)
    if (ids.length === 0) return null
    const toggle = (): void => {
        setExpanded(!expanded)
        try {
            localStorage.setItem(EXPANDED_STORAGE_KEY, String(!expanded))
        } catch {
            return
        }
    }
    return (
        <div className="mt-2 pt-1.5 border-t border-white/10" data-testid="sidebar-hidden-sessions" data-state={expanded ? 'expanded' : 'collapsed'}>
            <div className="flex items-center gap-1 px-1 min-h-6">
                <button
                    type="button"
                    data-testid="sidebar-hidden-toggle"
                    aria-expanded={expanded}
                    onClick={toggle}
                    className="flex-1 min-w-0 flex flex-wrap items-center gap-x-1.5 text-left text-xs text-gray-500 hover:text-gray-300 transition-colors"
                    title="Sessions you hid. They keep running"
                >
                    {expanded ? <ChevronDown size={12} className="shrink-0" /> : <ChevronRight size={12} className="shrink-0" />}
                    <EyeOff size={12} className="shrink-0" />
                    <span className="shrink-0">Hidden ({ids.length})</span>
                    {waiting > 0 && <span className="shrink-0 text-amber-300" data-testid="sidebar-hidden-waiting">· {waiting} waiting</span>}
                    {error > 0 && <span className="shrink-0 text-red-300" data-testid="sidebar-hidden-error">· {error} error</span>}
                </button>
                {expanded && groups.length > 1 && (
                    <button
                        type="button"
                        data-testid="sidebar-hidden-show-all"
                        onClick={() => onShowAgain(ids)}
                        className="shrink-0 px-1.5 py-0.5 rounded text-[11px] text-gray-400 hover:text-white hover:bg-white/10"
                    >
                        Show all
                    </button>
                )}
            </div>
            {expanded && groups.map((group) => (
                <div key={group.id} data-hidden-group={group.id}>
                    {group.entries.map((entry, index) => (
                        <HiddenRow
                            key={entry.session.id}
                            entry={entry}
                            indented={index > 0}
                            active={entry.session.id === activeSessionId}
                            fontSize={fontSize}
                            onSelect={onSelect}
                            onSessionContextMenu={onSessionContextMenu}
                            showAgain={index === 0 ? {
                                title: group.entries.length > 1 ? `Show it and the ${group.entries.length - 1} hidden with it` : 'Show it in the lists',
                                run: () => onShowAgain(group.entries.map((member) => member.session.id))
                            } : undefined}
                        />
                    ))}
                </div>
            ))}
        </div>
    )
}

function HiddenRow({ entry: { workspace, session }, indented, active, fontSize, onSelect, onSessionContextMenu, showAgain }: {
    entry: SessionEntry
    indented: boolean
    active: boolean
    fontSize?: number
    onSelect: SidebarHiddenSessionsProps['onSelect']
    onSessionContextMenu: SidebarHiddenSessionsProps['onSessionContextMenu']
    showAgain?: { title: string; run: () => void }
}) {
    const { status } = useSessionScreenStatus(session.id)
    const state = status && status.state !== 'idle' ? status.state : null
    return (
        <div
            data-hidden-session={session.id}
            data-active={active ? 'true' : undefined}
            className={`flex items-center gap-1 rounded pr-1 ${indented ? 'pl-7' : 'pl-4'} ${active ? 'bg-blue-500/20' : 'hover:bg-white/5'}`}
            onContextMenu={(event) => onSessionContextMenu(event, workspace.id, session.id)}
        >
            <button
                type="button"
                className="flex-1 min-w-0 flex items-center gap-1.5 py-1 text-left text-gray-400 hover:text-gray-200"
                style={{ fontSize }}
                title={`${session.name} — ${workspace.name}${status?.question ? `\n${status.question}` : ''}`}
                onClick={() => onSelect(workspace, session)}
            >
                <span className="truncate">{session.name}</span>
                {state && <span className={`w-2 h-2 rounded-full shrink-0 ${SCREEN_STATUS_COLORS[state]}`} data-hidden-status={state} />}
            </button>
            {showAgain && (
                <button
                    type="button"
                    data-testid="sidebar-hidden-show-again"
                    title={showAgain.title}
                    aria-label={`Show «${session.name}» again`}
                    onClick={showAgain.run}
                    className="shrink-0 flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-gray-400 hover:text-white hover:bg-white/10"
                >
                    <Eye size={11} aria-hidden="true" /> Show
                </button>
            )}
        </div>
    )
}
