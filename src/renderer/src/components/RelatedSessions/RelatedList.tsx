import { useEffect, useMemo, useState, type RefObject } from 'react'
import { Check, Columns2, Copy, Info, Plus, Search } from 'lucide-react'
import { SessionPeek, TerminalTemplate, Workspace } from '../../../../shared/types'
import { RELATED_ORDERS, RelatedEntry, RelatedOrder, SessionTree } from '../../utils/relatedSessions'
import { RelationFilterKey, entriesForFilter, treeMatchingName } from './RelationFilter'
import { MAX_LINKED_SESSIONS } from '../../utils/sessionLink'
import { relatedForAgent } from '../../utils/relatedForAgent'
import { RelationTree } from './RelationTree'
import { CopyNotice, useCopyWithNotice } from '../Sidebar/CopyNotice'
import { AddRelatedSession } from './AddRelatedSession'
import { NewSessionDialog } from '../NewSessionDialog'

interface RelatedListProps {
    /** The session in the middle (Map › Around <session> › List). */
    sessionId: string
    ownerName: string
    workspaces: Workspace[]
    tree: SessionTree
    /** The filter lives in the Map tab's top row: the Map view shares it. */
    filter: RelationFilterKey
    order: RelatedOrder
    onOrder: (order: RelatedOrder) => void
    peeks: ReadonlyMap<string, SessionPeek>
    /** One id: show it as a sidebar click does. Several: side by side in split view. The tab goes to the back. */
    onShowSessions: (sessionIds: string[]) => void
    /** What "New session" can run: the user's terminal templates. */
    templates: TerminalTemplate[]
    /** Starts a session the way the sidebar does and shows it; resolves to its id, or undefined when it failed. */
    onCreateSession: (workspaceId: string, template: TerminalTemplate, name: string) => Promise<string | undefined>
    /**
     * Esc peels this list's layers one at a time — the New session box, the help panel, the name filter's words. The
     * tab asks here first; false means nothing was left and Esc goes back to the session tab.
     */
    escapeRef: RefObject<(() => boolean) | null>
}

/** "Open side by side" puts this session in the first pane, so the others get the rest of the split view. */
const MAX_PICKED = MAX_LINKED_SESSIONS - 1

/** How long "Copy for agent" reads "Copied" — the checklist button's timing. */
const COPIED_MS = 1500

/** What the labels on a row mean; shown under the (i) button. */
const HELP_LINES: Array<[string, string]> = [
    ['Talk', 'a session with the Talk role — opened for you to talk in'],
    ['connected', 'an older pair: an agent typed into a session it had not opened (new pairs are not made this way)'],
    ['by hand', 'dragged onto a session in the sidebar, or added here — it goes under the session it was dropped on. An agent adds the same kind of pair when it takes over a session'],
    ['Grey text', "the session's project (workspace) name"],
    ['Idle / Working / Waiting for you / Starting / Exited', 'what the session is doing right now'],
    ['Dot', 'grey = idle · blue, pulsing = working · amber, pulsing = waiting for you · red = exited'],
    ['#', 'copy the session ID'],
    ['×', 'remove it from this list (the session keeps running)'],
    ['Drag', 'drop a session row onto another in the sidebar to put it under that one']
]

/**
 * The sessions that belong with one session, at a glance: state, last line and memo of each, one click to go there,
 * or several side by side. What the Related sessions dialog was, moved into the Map tab as «Around <session> › List»
 * (agent visualisation ④, decision 0017) — same rows, same buttons, same stored Sort and filter.
 */
export function RelatedList({ sessionId, ownerName, workspaces, tree, filter, order, onOrder, peeks, onShowSessions, templates, onCreateSession, escapeRef }: RelatedListProps) {
    /** words typed to narrow the rows by name (4c2d2e9c) — not kept: another session starts with every row */
    const [nameQuery, setNameQuery] = useState('')
    const [creating, setCreating] = useState(false)
    const [helpPinned, setHelpPinned] = useState(false)
    const [helpHover, setHelpHover] = useState(false)
    const [copiedForAgent, setCopiedForAgent] = useState(false)
    const entries: RelatedEntry[] = useMemo(
        () => [...tree.descendants, ...tree.ancestors, ...tree.siblings, ...tree.other],
        [tree]
    )
    const { notice, copy } = useCopyWithNotice()
    const relatedIds = useMemo(() => new Set(entries.map(entry => entry.session.id)), [entries])
    const visibleIds = useMemo(() => entries.map(entry => entry.session.id), [entries])
    const [selected, setSelected] = useState<string[]>([])

    // Another session in the middle: its own list, no ticks or words carried over.
    useEffect(() => {
        setSelected([])
        setNameQuery('')
        setCreating(false)
    }, [sessionId])

    // A selected session that closed (or was removed) cannot be opened any more.
    const liveSelection = selected.filter(id => visibleIds.includes(id))
    // What the filter lists. Ticks on rows it hides are kept for when they show again, but the count,
    // the limit, Open side by side and Copy for agent go by the ticks on screen (PR #141 review).
    const shownTree = useMemo(() => treeMatchingName(tree, nameQuery), [tree, nameQuery])
    const shownIds = useMemo(() => entriesForFilter(shownTree, filter).map(entry => entry.session.id), [shownTree, filter])
    const shownSelection = liveSelection.filter(id => shownIds.includes(id))
    const hiddenPicks = liveSelection.length - shownSelection.length

    escapeRef.current = () => {
        if (creating) setCreating(false)
        else if (helpPinned || helpHover) { setHelpPinned(false); setHelpHover(false) }
        else if (nameQuery) setNameQuery('')
        else return false
        return true
    }
    useEffect(() => () => { escapeRef.current = null }, [escapeRef])

    // A pinned help panel closes on a click anywhere else.
    useEffect(() => {
        if (!helpPinned) return
        const onMouseDown = (e: MouseEvent): void => {
            if (!(e.target as Element).closest('[data-related-help], [data-related-help-panel]')) setHelpPinned(false)
        }
        window.addEventListener('mousedown', onMouseDown, true)
        return () => window.removeEventListener('mousedown', onMouseDown, true)
    }, [helpPinned])

    const toggle = (id: string): void => {
        setSelected(prev => {
            if (prev.includes(id)) return prev.filter(x => x !== id)
            return prev.filter(x => shownIds.includes(x)).length >= MAX_PICKED ? prev : [...prev, id]
        })
    }
    // with nothing ticked: everything under All, else what the filter and the name filter show (df23dbd0)
    const agentPicks = shownSelection.length > 0 ? shownSelection : filter === 'all' && !nameQuery.trim() ? [] : shownIds
    const copyForAgent = async (): Promise<void> => {
        await navigator.clipboard.writeText(relatedForAgent({ id: sessionId, name: ownerName }, tree, peeks, agentPicks))
        setCopiedForAgent(true)
        setTimeout(() => setCopiedForAgent(false), COPIED_MS)
    }
    // The new session is listed with this one, then shown — which sends the Map tab to the back.
    const createSession = async (workspaceId: string, template: TerminalTemplate, name: string): Promise<boolean> => {
        const newId = await onCreateSession(workspaceId, template, name)
        if (!newId) return false
        await window.api.addSessionRelation(sessionId, newId)
        setCreating(false)
        return true
    }

    return (
        <>
        <div className="relative flex-1 min-h-0 flex flex-col" data-related-list={sessionId}>
            <div className="relative flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-1.5 border-b border-white/10" data-related-toolbar>
                <span className="text-xs text-gray-500 truncate min-w-0" data-related-title>Related to <span className="text-gray-300">{ownerName}</span></span>
                <button
                    onClick={() => setHelpPinned(open => !open)}
                    onMouseEnter={() => setHelpHover(true)}
                    onMouseLeave={() => setHelpHover(false)}
                    className={`shrink-0 p-1 rounded transition-colors ${helpPinned ? 'text-white bg-white/10' : 'text-gray-500 hover:text-white hover:bg-white/10'}`}
                    title="What do these labels mean?"
                    aria-label="What do these labels mean?"
                    aria-expanded={helpPinned || helpHover}
                    data-related-help
                >
                    <Info size={13} />
                </button>
                {entries.length > 0 && (
                    <>
                        <label className="ml-auto flex items-center gap-1 text-[11px] text-gray-500">
                            <Search size={11} aria-hidden="true" />
                            <input
                                type="search"
                                value={nameQuery}
                                onChange={e => setNameQuery(e.target.value)}
                                placeholder="Filter by name"
                                aria-label="Filter related sessions by name"
                                className="w-32 bg-white/5 border border-white/10 rounded px-1.5 py-0.5 text-[11px] text-gray-200 outline-none focus:border-blue-500/50"
                                data-related-name-filter
                            />
                        </label>
                        <label className="flex items-center gap-1.5 text-[11px] text-gray-500">
                            Sort
                            <select
                                value={order}
                                onChange={e => onOrder(e.target.value as RelatedOrder)}
                                className="bg-white/5 border border-white/10 rounded px-1.5 py-0.5 text-[11px] text-gray-200 outline-none focus:border-blue-500/50"
                                title="Order within each group. A session's own children stay under it."
                                data-related-order
                            >
                                {RELATED_ORDERS.map(item => (
                                    <option key={item.key} value={item.key} className="bg-gray-900">{item.label}</option>
                                ))}
                            </select>
                        </label>
                    </>
                )}
                <button
                    onClick={() => setCreating(open => !open)}
                    className={`${entries.length > 0 ? '' : 'ml-auto'} shrink-0 flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors ${creating ? 'bg-white/10 text-white' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                    title="Start a session and list it here"
                    aria-expanded={creating}
                    data-related-new
                >
                    <Plus size={12} />
                    {/* A narrow window keeps the icon: the other controls need the room. */}
                    <span className="hidden min-[480px]:inline">New session</span>
                </button>
                {/* Floats over the list instead of pushing it down; hover peeks, a click pins it. */}
                {(helpPinned || helpHover) && (
                    <ul
                        className="absolute left-3 right-3 top-full z-20 px-3 py-2.5 space-y-1 rounded-lg border border-white/10 bg-gray-900/95 backdrop-blur shadow-xl text-[11px] text-gray-400"
                        data-related-help-panel
                        onMouseEnter={() => setHelpHover(true)}
                        onMouseLeave={() => setHelpHover(false)}
                    >
                        {HELP_LINES.map(([term, meaning]) => (
                            <li key={term}><span className="text-gray-200">{term}</span> — {meaning}</li>
                        ))}
                    </ul>
                )}
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto py-1 px-2" data-related-scroll>
                {entries.length === 0 && (
                    <div className="px-4 py-6 text-center text-xs text-gray-500" data-related-empty>
                        No related sessions yet. Sessions an agent here opens or works in through the
                        Control API show up on their own; add one by hand below.
                    </div>
                )}
                {entries.length > 0 && nameQuery.trim() && shownIds.length === 0 && (
                    <div className="px-4 py-6 text-center text-xs text-gray-500" data-related-name-empty>
                        No related session matches «{nameQuery.trim()}».
                    </div>
                )}
                <RelationTree
                    tree={shownTree}
                    ownerName={ownerName}
                    peeks={peeks}
                    selected={shownSelection}
                    selectionFull={shownSelection.length >= MAX_PICKED}
                    onToggle={toggle}
                    onShow={id => onShowSessions([id])}
                    onRemove={id => void window.api.removeSessionRelation(sessionId, id)}
                    onCopyId={id => void copy(id, 'session ID')}
                    filter={filter}
                    hideEmptyNote={Boolean(nameQuery.trim())}
                />
            </div>

            {shownIds.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-4 py-2 border-t border-white/10">
                    {/* A narrow window gives the hint its own line instead of a thin column beside the buttons. */}
                    <span className="text-[11px] text-gray-500 basis-full min-[560px]:basis-auto min-[560px]:flex-1 min-w-0">
                        {shownSelection.length === 0
                            ? `Click a session to go there, or tick up to ${MAX_PICKED} to see them beside this one.`
                            : `${shownSelection.length} of ${MAX_PICKED} selected — opens beside this session`}
                        {hiddenPicks > 0 && (
                            <span className="block text-gray-600" data-related-hidden-picks>{hiddenPicks} hidden by filter</span>
                        )}
                    </span>
                    <button
                        onClick={() => void copyForAgent()}
                        className="ml-auto shrink-0 flex items-center gap-1 px-2 py-1 rounded text-xs text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
                        title={shownSelection.length === 0
                            ? 'Copy these sessions with how an agent reaches them — paste it to an agent'
                            : 'Copy the ticked sessions with how an agent reaches them — paste it to an agent'}
                        data-related-copy-agent
                    >
                        {copiedForAgent ? <Check size={12} /> : <Copy size={12} />}
                        {copiedForAgent ? 'Copied' : 'Copy for agent'}
                    </button>
                    <button
                        onClick={() => onShowSessions([sessionId, ...shownSelection])}
                        disabled={shownSelection.length === 0}
                        className="shrink-0 flex items-center gap-1 px-2.5 py-1 rounded text-xs text-white bg-blue-600 hover:bg-blue-500 disabled:bg-white/5 disabled:text-gray-500 disabled:cursor-not-allowed transition-colors"
                        data-related-open-split
                    >
                        <Columns2 size={12} />
                        Open side by side
                    </button>
                </div>
            )}

            <AddRelatedSession
                sessionId={sessionId}
                workspaces={workspaces}
                relatedIds={relatedIds}
                onAdd={id => void window.api.addSessionRelation(sessionId, id)}
            />
            <CopyNotice notice={notice} />
        </div>
            {/* Over the whole tab, not a block in the list pushing it down (report d2b01912) */}
            {creating && (
                <NewSessionDialog
                    source="related"
                    defaultWorkspaceId={workspaces.find(w => w.sessions?.some(s => s.id === sessionId))?.id ?? workspaces[0]?.id ?? ''}
                    workspaces={workspaces}
                    templates={templates}
                    onCreate={createSession}
                    onCancel={() => setCreating(false)}
                    note='Opens it and lists it here under "Added by hand".'
                />
            )}
        </>
    )
}
