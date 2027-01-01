import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Folder, Search, Server, X } from 'lucide-react'
import type { PhoneSession, PhoneSessionsResponse } from '../../../shared/phone'
import { PhoneMemoPanel } from './PhoneMemoPanel'
import { useListMemoEntry } from './usePhoneMemoEntry'
import { countStates, foldTreeLines, listedSessions, listLines, NO_FOLDER_PART, searchLines, treeLines, type ListFilter, type TreeBranch } from './sessionListLines'
import { PhoneStatusSummary } from './PhoneStatusSummary'
import { SessionRow } from './SessionRow'
import { OtherMacRow } from './OtherMacRow'
import { PhoneRowAnswers } from './PhoneRowAnswers'
import { usePhoneChatSettings } from './phoneChatSettings'
import { drivesChat } from '../../../shared/conversation'
import { SessionRowMenu } from './SessionRowMenu'
import { PhoneEndSheet } from './PhoneEndSheet'
import { PhoneBotsGroup } from './PhoneBotsGroup'
import { botTitle } from '../../../shared/bots'
import { PhoneBotQuestionsSheet } from './PhoneBotQuestionsSheet'
import type { ListLayout } from './phoneListLayout'
import { usePressGuard } from './usePressGuard'
import type { BotItemsPart } from '../../../shared/botItems'
import { HOST_LOGIN_ENDED_TEXT } from '../../../shared/terminalHostLogin'

/**
 * The sessions on the Mac, read only, as one list in the Mac's own order: the sidebar's
 * «All sessions» (List) top to bottom. main orders it with the sidebar's functions, so this
 * only draws it — it never sorts. Like the Mac it marks where each session folder starts and
 * puts a line under the pinned sessions; each row carries its workspace's name. A dot says
 * working (blue) or waiting for you (amber, with the question). A press held on a row renames it
 * (SessionRow, ebf8dec6), and its ⋯ shows the same and the memo (f683eafe), Pin to Top and Move to Folder
 * (decision 0009 amendment 2026-12-03); no create or delete.
 * Its head's `View ▾` picks List or Tree — Tree only where the Mac offers it, the same forest (7c4165af, phone-gap-1202) —
 * and in List one button folds or unfolds every session folder at once, as the Mac's (09aa3d01). Under the head, the status
 * line (agent visualisation ②): the Mac sidebar's order — View ▾, then the summary, then the list.
 */

/**
 * Where the list was scrolled, kept across the drawer closing (it unmounts) — b85fc49b: every close
 * put the list back at the top. Module memory: the page's life, like the Mac sidebar's own scroll.
 */
let savedScrollTop = 0
/**
 * The status summary's filter (agent visualisation ②), kept like the scroll: across the drawer closing on a tap,
 * so the next waiting session is one tap away — not across a reload (not stored).
 */
let savedFilter: ListFilter | null = null

/**
 * Which session folders are folded shut in List (b61af757) — this phone's own choice, as the Mac keeps its
 * own (`sidebar-no-folder-expanded` and the folders' isExpanded). A list of folder ids, `none` for «No folder».
 * Storage can throw (a private window) or hold anything: then nothing is folded.
 */
const FOLDED_KEY = 'phone-session-folders-collapsed'
const TREE_FOLDED_KEY = 'phone-session-tree-collapsed'
function readFolded(key = FOLDED_KEY): Set<string> {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
        return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : [])
    } catch {
        return new Set()
    }
}
function keepFolded(folded: ReadonlySet<string>, key = FOLDED_KEY): void {
    try {
        localStorage.setItem(key, JSON.stringify([...folded]))
    } catch {
        // not kept: the next visit starts unfolded
    }
}
/** how far a Tree row moves right per level */
const TREE_INDENT_PX = 14

const BRANCH_PARTS = [
    { state: 'waiting', label: 'waiting' },
    { state: 'error', label: 'error' },
    { state: 'done', label: 'done' }
] as const

function BranchCount({ sessionId, branch }: { sessionId: string; branch: TreeBranch }) {
    const parts = BRANCH_PARTS.filter((part) => branch[part.state] > 0)
    const worded = parts.length === 1
    return (
        <span
            className="phone-tree-count"
            data-tree-hidden-count={sessionId}
            data-tone={parts[0]?.state}
            aria-label={[`${branch.count} folded`, ...parts.map((part) => `${branch[part.state]} ${part.label}`)].join(', ')}
        >
            +{branch.count}
            {parts.map((part) => (
                <span key={part.state} className={`phone-tree-count-${part.state}`} data-tree-part={part.state}>
                    {worded ? ` · ${branch[part.state]} ${part.label}` : ` · ${branch[part.state]}`}
                </span>
            ))}
        </span>
    )
}

export function SessionList({
    data,
    layout = 'list',
    activeId,
    canRename = false,
    onOpen,
    onRenamed,
    onEnded,
    onChanged,
    macName,
    onLead,
    onOpenBotSession
}: {
    data: PhoneSessionsResponse | null
    /** List or Tree: the tab bar's choice (PhoneApp keeps it) */
    layout?: ListLayout
    activeId: string | null
    /** this device may type (drive): a held press renames */
    canRename?: boolean
    onOpen: (session: PhoneSession) => void
    /** the Mac kept this name — shown at once, before the next list poll */
    onRenamed?: (id: string, name: string) => void
    /** the Mac closed this session (End session, f683eafe r2): drop it before the next list poll */
    onEnded?: (id: string) => void
    /** a pin or a folder move the Mac kept: read the list now, not at the next poll (main orders it) */
    onChanged?: () => void
    macName?: string
    onLead?: (session: PhoneSession) => void
    /** a bot row's session, to show in Chat */
    onOpenBotSession?: (sessionId: string) => void
}) {
    const [botItems, setBotItems] = useState<{ bot: string; part: BotItemsPart } | null>(null)
    const closeQuestions = useCallback(() => setBotItems(null), [])
    const [renamingId, setRenamingId] = useState<string | null>(null)
    const rowAnswersOn = usePhoneChatSettings().rowAnswers
    // the ⋯ menu that is open (f683eafe), and the memo it opened — over the drawer (written there too: the ⋯ is for drive devices)
    const [menuId, setMenuId] = useState<string | null>(null)
    const { memoId, openMemo, closeMemo } = useListMemoEntry()
    // the session whose End session question is open — as it was when asked: a list read that drops it
    // meanwhile (ended elsewhere) leaves the sheet up, and End then finds it gone (404) and closes
    const [endSession, setEndSession] = useState<PhoneSession | null>(null)
    const closeEnd = useCallback(() => setEndSession(null), [])
    const closeMenu = useCallback(() => setMenuId(null), [])
    const [folded, setFolded] = useState<ReadonlySet<string>>(readFolded)
    const toggleFolded = useCallback((part: string) => {
        setFolded((before) => {
            const next = new Set(before)
            if (!next.delete(part)) next.add(part)
            keepFolded(next)
            return next
        })
    }, [])
    /** Fold (`true`) or unfold every part the list shows now; a saved id of a folder since deleted is left as it is. */
    const foldAll = useCallback((parts: string[], shut: boolean) => {
        setFolded((before) => {
            const next = new Set(before)
            for (const part of parts) {
                if (shut) next.add(part)
                else next.delete(part)
            }
            keepFolded(next)
            return next
        })
    }, [])
    const [treeFolded, setTreeFolded] = useState<ReadonlySet<string>>(() => readFolded(TREE_FOLDED_KEY))
    const knownIds = data?.sessions
    const otherMacs = data?.otherMacs
    const toggleTreeFolded = useCallback(
        (id: string) => {
            setTreeFolded((before) => {
                const present = new Set([...(knownIds ?? []), ...(otherMacs ?? []).flatMap((mac) => mac.sessions)].map((session) => session.id))
                const next = new Set([...before].filter((saved) => present.has(saved)))
                if (!next.delete(id)) next.add(id)
                keepFolded(next, TREE_FOLDED_KEY)
                return next
            })
        },
        [knownIds, otherMacs]
    )
    // the Mac's «Show Session Tree» off: no tree comes, and the list is List whatever was picked
    const treeShown = layout === 'tree' && !!data?.tree
    // a search over the list (1b92a570): the head's magnifier opens a box; empty box = the whole list
    const [searching, setSearching] = useState(false)
    const [query, setQuery] = useState('')
    const found = data && searching ? searchLines(data, query) : null
    const [filter, setFilterState] = useState<ListFilter | null>(savedFilter)
    const setFilter = useCallback((next: ListFilter | null) => {
        savedFilter = next
        setFilterState(next)
    }, [])
    // the summary hides while the search box is open (as on the Mac, even before a word is typed), and its filter
    // waits until the box closes — a filter the line no longer shows would hide rows without saying why
    const shownFilter = searching ? null : filter
    const treeShownLines = data && treeShown ? treeLines(data, shownFilter, folded, renamingId) : null
    const lines = found ?? (treeShownLines ? foldTreeLines(treeShownLines, treeFolded, activeId) : data ? listLines(data, folded, shownFilter, renamingId) : [])
    // a row gone from the list (ended, folded away) takes its name box along: back later, it must not open by itself
    // and take the keyboard from where the person types now
    const renamingShown = lines.some((line) => line.kind === 'row' && line.session.id === renamingId)
    useEffect(() => {
        if (renamingId !== null && !renamingShown) setRenamingId(null)
    }, [renamingId, renamingShown])
    // nothing in that state (not: all of it inside folded folders — their headings still say so)
    const filteredEmpty = !!data && !!shownFilter && !renamingShown && !listedSessions(data).some((session) => session.state === shownFilter)
    // the parts List heads now (session folders and «No folder»): what fold-all folds. Counted from the headings drawn,
    // not the saved set — that can hold a folder deleted since. None in Tree or without session folders.
    // searching (even with the box still empty) hides it: the result is flat, and the box is what the head is for now
    // a status filter keeps it: it folds or unfolds the headings the filter left (the ones it shows), as the Mac's
    // header button stays while a pill filters — the folders it hides keep their own state for when the filter lets go
    const parts = searching || treeShown ? [] : lines.flatMap((line) => (line.kind === 'folder' && line.collapsible ? [line.folderId ?? NO_FOLDER_PART] : []))
    const anyOpen = lines.some((line) => line.kind === 'folder' && line.collapsible && !line.collapsed)
    const list = useRef<HTMLElement>(null)
    const guard = usePressGuard(list, { onlyAimed: true })
    // before paint: the drawer opens where it was left, not at the top and then jumping
    const hasRows = lines.length > 0
    useLayoutEffect(() => {
        if (list.current && hasRows) list.current.scrollTop = savedScrollTop
    }, [hasRows])

    return (
        <nav
            ref={list}
            {...guard}
            className="phone-list"
            data-testid="phone-session-list"
            aria-label="Sessions"
            onScroll={(event) => {
                // a search's or a filter's short result is not where the list was
                if (!found && !shownFilter) savedScrollTop = event.currentTarget.scrollTop
            }}
        >
            <div className="phone-list-head">
                <span className="phone-list-title">{treeShown ? 'Tree' : 'All sessions'}</span>
                {data && <span className="phone-group-count">{listedSessions(data).length}</span>}
                {/* no «N waiting» here any more: the status line right under the head counts it, as a pill that filters
                    (phone-gap-1202 r2 — the two said the same number one line apart) */}
                {parts.length > 0 && (
                    <button
                        type="button"
                        className="phone-list-head-button"
                        data-testid="phone-list-collapse-all"
                        data-state={anyOpen ? 'expanded' : 'collapsed'}
                        aria-label={anyOpen ? 'Collapse all folders' : 'Expand all folders'}
                        onClick={() => foldAll(parts, anyOpen)}
                    >
                        {anyOpen ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />}
                    </button>
                )}
                {data && data.sessions.length > 0 && (
                    <button
                        type="button"
                        className="phone-list-head-button phone-list-search-toggle"
                        aria-label={searching ? 'Close search' : 'Search sessions'}
                        aria-pressed={searching}
                        data-testid="phone-list-search-toggle"
                        onClick={() => {
                            setSearching((on) => !on)
                            setQuery('')
                        }}
                    >
                        {searching ? <X size={15} /> : <Search size={15} />}
                    </button>
                )}
            </div>
            {searching && (
                <form
                    className="phone-list-search"
                    role="search"
                    onSubmit={(event) => {
                        // Return opens the first match, as the Mac sidebar's search does
                        event.preventDefault()
                        const first = found?.find((line) => line.kind === 'row')
                        if (first?.kind === 'row') onOpen(first.session)
                    }}
                >
                    <Search size={13} aria-hidden="true" />
                    <input
                        // not type=search: its own clear ✕ would sit beside the head's
                        type="text"
                        inputMode="search"
                        // opened by a tap on the magnifier: the keyboard is wanted now
                        autoFocus
                        value={query}
                        placeholder="Session, workspace or folder"
                        aria-label="Search sessions"
                        data-testid="phone-list-search"
                        enterKeyHint="go"
                        autoCapitalize="off"
                        autoCorrect="off"
                        onChange={(event) => setQuery(event.target.value)}
                    />
                </form>
            )}
            {data?.hostLoginEnded && !searching && (
                <div className="phone-offline" role="status" data-testid="phone-host-login-ended">{HOST_LOGIN_ENDED_TEXT} To fix it, press «End all and reopen» in CLI Manager on the Mac.</div>
            )}
            {data && !searching && listedSessions(data).length > 0 && <PhoneStatusSummary counts={countStates(data)} filter={filter} onFilter={setFilter} />}
            {filteredEmpty && (
                <div className="phone-empty" data-testid="phone-list-filter-empty">
                    No session matches the filter.
                    <button type="button" className="phone-status-empty-clear" data-testid="phone-list-filter-clear" onClick={() => setFilter(null)}>Clear filter</button>
                </div>
            )}
            {data && !searching && onOpenBotSession && (
                <PhoneBotsGroup macName={macName} onLead={onLead} data={data} activeId={activeId} canDrive={canRename} onOpened={onOpenBotSession} onItems={(bot, part) => setBotItems({ bot, part })} />
            )}
            {found && found.length === 0 && <div className="phone-empty" data-testid="phone-list-search-empty">No session matches “{query.trim()}”.</div>}
            {!data && <div className="phone-empty">Loading sessions…</div>}
            {data && data.sessions.length === 0 && !data.otherMacs?.length && <div className="phone-empty">No sessions on the Mac.</div>}
            {lines.map((line) => {
                if (line.kind === 'folder' && line.collapsible) {
                    const part = line.folderId ?? NO_FOLDER_PART
                    return (
                        <button
                            key={line.key}
                            type="button"
                            className="phone-list-folder phone-list-folder-toggle"
                            data-testid="phone-list-folder"
                            data-folder-id={line.folderId ?? ''}
                            data-state={line.collapsed ? 'collapsed' : 'expanded'}
                            data-count={line.count}
                            aria-expanded={!line.collapsed}
                            onClick={() => toggleFolded(part)}
                        >
                            {line.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                            {line.folderId && <Folder size={12} />}
                            <span>{line.title}</span>
                            {!!line.waiting && <span className="phone-list-folder-waiting" data-folder-waiting={line.waiting}>· {line.waiting} waiting</span>}
                        </button>
                    )
                }
                if (line.kind === 'folder') {
                    return (
                        <div key={line.key} className="phone-list-folder" data-testid="phone-list-folder" data-folder-id={line.folderId ?? ''}>
                            {line.folderId && <Folder size={12} />}
                            <span>{line.title}</span>
                        </div>
                    )
                }
                if (line.kind === 'divider') return <div key={line.key} role="separator" className="phone-list-divider" data-testid="phone-pinned-divider" />
                if (line.kind === 'mac') {
                    return (
                        <div key={line.key} data-testid="phone-other-mac" data-mac-id={line.mac.id} data-unreachable={line.mac.unreachable ? 'true' : undefined}>
                            <button
                                type="button"
                                className="phone-list-folder phone-list-folder-toggle"
                                data-state={line.collapsed ? 'collapsed' : 'expanded'}
                                data-count={line.mac.sessions.length}
                                aria-expanded={!line.collapsed}
                                onClick={() => toggleFolded(line.part)}
                            >
                                {line.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                                <Server size={12} />
                                <span>{line.mac.name}</span>
                            </button>
                            <div className="phone-other-note" data-testid="phone-other-note">{line.mac.note}</div>
                        </div>
                    )
                }
                const renaming = line.kind === 'row' && line.session.id === renamingId
                const branch = line.branch
                return (
                    <div
                        key={line.key}
                        className="phone-row-wrap"
                        data-press={line.session.id}
                        data-tree-depth={line.depth}
                        data-tree-holds-active={branch?.holdsActive ? line.session.id : undefined}
                        style={line.depth ? { paddingLeft: line.depth * TREE_INDENT_PX } : undefined}
                    >
                        {branch && (
                            <button
                                type="button"
                                className="phone-tree-fold"
                                data-testid="phone-tree-fold"
                                data-session-id={line.session.id}
                                aria-expanded={!branch.collapsed}
                                aria-label={branch.collapsed ? `Expand ${line.session.name}` : `Collapse ${line.session.name}`}
                                onClick={() => toggleTreeFolded(line.session.id)}
                            >
                                {branch.collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                            </button>
                        )}
                        {branch === null && <span className="phone-tree-fold-space" aria-hidden="true" />}
                        {line.kind === 'other' ? (
                            <OtherMacRow session={line.session} mac={line.mac} underOwnHeading={line.underOwnHeading} badge={branch?.collapsed ? <BranchCount sessionId={line.session.id} branch={branch} /> : undefined} />
                        ) : (<>
                        <SessionRow
                            session={line.session}
                            badge={branch?.collapsed ? <BranchCount sessionId={line.session.id} branch={branch} /> : undefined}
                            logo={line.session.templateId ? data?.templateLogos?.[line.session.templateId] : undefined}
                            active={line.session.id === activeId}
                            renaming={renaming}
                            canRename={canRename}
                            onOpen={onOpen}
                            onRename={(session) => setRenamingId(session.id)}
                            onRenamed={(session, kept) => {
                                setRenamingId(null)
                                onRenamed?.(session.id, kept)
                            }}
                            onCancelRename={() => setRenamingId(null)}
                        />
                        {canRename && !renaming && (
                            <SessionRowMenu
                                session={line.session}
                                open={menuId === line.session.id}
                                onToggle={() => setMenuId((open) => (open === line.session.id ? null : line.session.id))}
                                onClose={closeMenu}
                                onRename={() => {
                                    setMenuId(null)
                                    setRenamingId(line.session.id)
                                }}
                                onMemo={() => {
                                    setMenuId(null)
                                    openMemo(line.session.id)
                                }}
                                onEnd={() => {
                                    setMenuId(null)
                                    setEndSession(line.session)
                                }}
                                folders={data?.allSessionFolders}
                                onChanged={onChanged}
                            />
                        )}
                        {rowAnswersOn && canRename && !renaming && line.session.state === 'waiting' && drivesChat(line.session.agent) && <PhoneRowAnswers session={line.session} />}
                        </>)}
                    </div>
                )
            })}
            {memoId && (
                <PhoneMemoPanel
                    sessionId={memoId}
                    name={data?.sessions.find((s) => s.id === memoId)?.name ?? ''}
                    canWrite={canRename}
                    onClose={closeMemo}
                />
            )}
            {botItems && (
                <PhoneBotQuestionsSheet bot={botItems.bot} title={botTitle(data?.bots?.find((bot) => bot.name === botItems.bot) ?? { name: botItems.bot })} openedAt={botItems.part} canAnswer={canRename} onClose={closeQuestions} onAnswered={() => onChanged?.()} />
            )}
            {endSession && (
                <PhoneEndSheet
                    session={data?.sessions.find((row) => row.id === endSession.id) ?? { ...endSession, runsOn: undefined }}
                    onCancel={closeEnd}
                    onEnded={(id) => {
                        setEndSession(null)
                        onEnded?.(id)
                    }}
                />
            )}
        </nav>
    )
}
