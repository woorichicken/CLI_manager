import React, { useState } from 'react'
import clsx from 'clsx'
import { ChevronDown, ChevronRight, Server } from 'lucide-react'
import { retryHostCatalog } from '../../hooks/useHostCatalog'
import { asOfWords, cannotReachWords, catalogRowState, refusalLabel, whyNotOpened, type HostReachView } from '../../../../shared/hostCatalog'
import { isSessionWorkRole } from '../../../../shared/sessionLabels'
import { mergedForest, openableRows, type MergedRow, type OtherMacGroup, type OtherMacSession } from '../../utils/otherMacs'
import type { ForestEntry, TreeGuide } from '../../utils/relatedSessions'
import { TreeGuideLines, treeLineX, TREE_INDENT_PX, TREE_ROW_PAD_PX, type TreeBranch } from './SessionItem'
import { SessionRoleIcon } from './SessionRoleIcon'
import { TreeBranchCount } from './TreeBranchCount'
import { foldRows, useTreeFolds } from './treeFolds'

const COLLAPSED_KEY = 'sidebar-host-catalog-collapsed'

function readCollapsed(): Set<string> {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
        return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [])
    } catch {
        return new Set()
    }
}

/** Whether a Mac is folded shut: kept on this machine, one choice for every view. */
function useMacFold(hostId: string): { shut: boolean; toggle: () => void } {
    const [shut, setShut] = useState(() => readCollapsed().has(hostId))
    return {
        shut,
        toggle: () => {
            const next = readCollapsed()
            if (shut) next.delete(hostId)
            else next.add(hostId)
            setShut(!shut)
            try {
                localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]))
            } catch { /* storage blocked: the fold just won't survive a restart */ }
        }
    }
}

const STATE_DOT: Record<ReturnType<typeof catalogRowState>['state'], string | null> = {
    waiting: 'bg-amber-400',
    working: 'bg-blue-500',
    exited: 'bg-gray-600',
    starting: 'border border-gray-400',
    idle: null
}

function Why({ children, fix }: { children: React.ReactNode; fix: string | null }) {
    return (
        <>
            <div>{children}</div>
            {fix && <div className="mt-0.5 text-gray-200">{fix}</div>}
        </>
    )
}

/**
 * One session of another Mac that this Mac cannot open, in its place in the tree (decision 0030): dimmed, read only. A
 * press says how it stands and why it does not open.
 */
export function OtherMacRow({ session: { row, host }, depth = 0, branch, guide, inHost, fontSize }: {
    session: OtherMacSession
    depth?: number
    branch?: TreeBranch | null
    guide?: TreeGuide
    /** The Mac whose heading it is drawn under: another's rows say their Mac. */
    inHost?: string
    fontSize: number
}) {
    const [open, setOpen] = useState(false)
    const { state, words } = catalogRowState(row)
    const dot = STATE_DOT[state]
    const reason = whyNotOpened(row, host)
    // the tree's lines run on beside the opened note
    const linesPast = guide ? [...guide.through, ...(guide.continues ? [depth] : []), ...(guide.opensDown ? [depth + 1] : [])] : []
    const said = row.lastOutputAt > 0 ? ` · last output ${asOfWords(row.lastOutputAt)}` : ''
    return (
        <div data-host-catalog-row={row.id} data-tree-depth={depth > 0 ? depth : undefined} data-host-unreachable={host.unreachable ? 'true' : undefined}>
            <div
                className="relative flex items-center gap-1 py-1 px-1.5 rounded text-sm text-gray-400 hover:bg-white/5"
                style={depth > 0 ? { paddingLeft: TREE_ROW_PAD_PX + depth * TREE_INDENT_PX } : undefined}
            >
                {guide && <TreeGuideLines depth={depth} guide={guide} leaf={!branch} />}
                {branch ? (
                    <button
                        type="button"
                        data-tree-toggle={row.id}
                        aria-expanded={!branch.collapsed}
                        onClick={branch.onToggle}
                        className="shrink-0 w-3 flex justify-center rounded text-gray-500 hover:text-white hover:bg-white/10"
                        title={branch.collapsed ? `Show the ${branch.hiddenCount} below` : 'Fold what is below'}
                    >
                        {branch.collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    </button>
                ) : branch === null && <span aria-hidden className="shrink-0 w-3" />}
                <button
                    type="button"
                    onClick={() => setOpen((was) => !was)}
                    aria-expanded={open}
                    title={`${row.name} — ${words} on ${host.name}. ${reason.why}`}
                    className="flex flex-1 items-center gap-2 min-w-0 rounded text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-400"
                >
                    <span className={clsx('flex flex-1 items-center gap-2 min-w-0', host.unreachable ? 'opacity-50' : 'opacity-60')}>
                        {isSessionWorkRole(row.role) ? <SessionRoleIcon role={row.role} /> : <Server size={14} className="shrink-0 text-gray-500" aria-hidden />}
                        <span className="truncate min-w-0" style={{ fontSize: `${fontSize}px` }}>{row.name}</span>
                        {host.hostId !== inHost && (
                            <span data-host-catalog-mac className="shrink-0 max-w-[80px] truncate rounded border border-dashed border-gray-500/50 px-1 text-[10px] leading-4 text-gray-400">{host.name}</span>
                        )}
                        {branch?.collapsed && <TreeBranchCount sessionId={row.id} hiddenIds={branch.hiddenIds ?? []} />}
                        <span data-host-catalog-line className="min-w-0 shrink-[1000] flex-1 truncate text-[10px] text-gray-500">{row.lastLine}</span>
                    </span>
                    {dot && <span data-host-catalog-state={state} title={words} className={`w-2 h-2 rounded-full shrink-0 ${dot}`} />}
                </button>
            </div>
            {open && (
                <div className="relative">
                    {linesPast.map((level) => <span key={level} aria-hidden className="pointer-events-none absolute w-px bg-gray-600" style={{ left: treeLineX(level), top: 0, bottom: -2 }} />)}
                    <div
                        data-host-catalog-note
                        className="mb-1 mr-1 rounded border border-white/10 bg-white/5 px-2 py-1 text-[11px] leading-4 text-gray-300"
                        style={{ marginLeft: TREE_ROW_PAD_PX + depth * TREE_INDENT_PX + 14 }}
                    >
                        <div className="text-gray-400">{words} on {host.name}{said}</div>
                        {row.lastLine && <div className="break-words font-mono text-[10px] text-gray-400">{row.lastLine}</div>}
                        <Why fix={reason.fix}>{reason.why}</Why>
                    </div>
                </div>
            )}
        </div>
    )
}

/** Another Mac's name, how it stands, and its rows (drawn by the caller, whose own session rows may be among them). */
function MacHeading({ host, count, collapsed, onToggle }: { host: HostReachView; count: number; collapsed: boolean; onToggle: () => void }) {
    const [asking, setAsking] = useState(false)
    const [explained, setExplained] = useState(false)
    const label = refusalLabel(host)
    const reason = whyNotOpened(null, host)
    const retry = async (): Promise<void> => {
        setAsking(true)
        try {
            await retryHostCatalog()
        } finally {
            setAsking(false)
        }
    }
    const small = 'ml-auto shrink-0 rounded border border-white/15 px-1 text-[10px] text-gray-300 hover:bg-white/10 disabled:opacity-50'
    return (
        <>
            <button
                type="button"
                data-host-catalog-heading
                onClick={onToggle}
                aria-expanded={!collapsed}
                disabled={!count}
                className="w-full flex items-center gap-1.5 min-w-0 rounded px-1.5 py-0.5 text-xs text-gray-300 hover:bg-white/5 disabled:hover:bg-transparent"
            >
                {count > 0 ? (collapsed ? <ChevronRight size={12} className="shrink-0" /> : <ChevronDown size={12} className="shrink-0" />) : <span className="w-3 shrink-0" />}
                <Server size={12} className={clsx('shrink-0', host.unreachable || label ? 'text-gray-500' : 'text-teal-300')} aria-hidden />
                <span className="truncate">{host.name}</span>
                {count > 0 && <span className="text-gray-500 shrink-0">({count})</span>}
            </button>
            {host.unreachable && (
                <div className="flex items-center gap-2 pl-6 pr-1 min-w-0">
                    <span data-host-unreachable-label className="truncate min-w-0 text-[10px] text-gray-400" title={cannotReachWords(host.name, host.asOf)}>
                        {host.asOf !== null ? `Can't reach · as of ${asOfWords(host.asOf)}` : "Can't reach"}
                    </span>
                    <button type="button" data-host-retry disabled={asking} onClick={() => void retry()} className={small}>
                        {asking ? 'Trying…' : 'Retry'}
                    </button>
                </div>
            )}
            {label && (
                <div className="flex items-center gap-2 pl-6 pr-1 min-w-0">
                    <span data-host-refusal={host.refusal ?? 'passed-on'} className="truncate min-w-0 text-[10px] text-amber-300/80" title={reason.why}>{label}</span>
                    <button type="button" data-host-why aria-expanded={explained} onClick={() => setExplained((was) => !was)} className={small}>Why</button>
                </div>
            )}
            {label && explained && (
                <div data-host-why-note className="ml-6 mr-1 my-1 rounded border border-white/10 bg-white/5 px-2 py-1 text-[11px] leading-4 text-gray-300">
                    <Why fix={reason.fix}>{reason.why}</Why>
                </div>
            )}
        </>
    )
}

/** One other Mac: its heading and its rows. Folded, the sessions this Mac can open stay in view. */
export function MacGroup<E extends ForestEntry>({ group, allOpen = false, children }: { group: OtherMacGroup<E>; allOpen?: boolean; children: (rows: MergedRow<E>[]) => React.ReactNode }) {
    const { host, rows } = group
    const fold = useMacFold(host.hostId)
    const shut = !allOpen && fold.shut
    return (
        <div
            data-host-catalog-host={host.hostId}
            data-host-passed-on={host.passedOn ? 'true' : undefined}
            data-host-unreachable={host.unreachable ? 'true' : undefined}
            className="mt-2"
        >
            <MacHeading host={host} count={rows.length} collapsed={shut} onToggle={fold.toggle} />
            {children(shut ? openableRows(rows) : rows)}
        </div>
    )
}

/**
 * The other Macs' sessions this Mac cannot open, at the end of the list in the views that are not a tree (List, Folders)
 * and among the search results (`allOpen`): each Mac's own tree, dimmed. All sessions › Tree draws them in their places
 * instead (SidebarSessionTree).
 */
export function SidebarHostCatalog({ hosts, fontSize, allOpen = false }: { hosts: readonly HostReachView[]; fontSize: number; allOpen?: boolean }) {
    const folds = useTreeFolds()
    const groups = mergedForest([], [], hosts).macs
    if (!groups.length) return null
    // this Mac's own folds are in the list too, and this view does not know its sessions: the Tree drops the ones gone
    const toggle = (id: string): void => folds.toggle(id, () => true)
    return (
        <div data-sidebar-host-catalog className="mt-2 border-t border-white/10 pt-1">
            {groups.map((group) => (
                <MacGroup key={group.host.hostId} group={group} allOpen={allOpen}>
                    {(rows) => foldRows(rows, allOpen ? NOTHING_FOLDED : folds.collapsed, undefined, toggle).map(({ id, other, depth, branch, guide }) =>
                        other && <OtherMacRow key={id} session={other} depth={depth} branch={allOpen ? null : branch} guide={guide} inHost={group.host.hostId} fontSize={fontSize} />
                    )}
                </MacGroup>
            ))}
        </div>
    )
}

const NOTHING_FOLDED: ReadonlySet<string> = new Set()
