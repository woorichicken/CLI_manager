import { useState } from 'react'
import clsx from 'clsx'
import { ChevronDown, ChevronRight, Server } from 'lucide-react'
import { retryHostCatalog, useHostCatalogHosts } from '../../hooks/useHostCatalog'
import { asOfWords, cannotReachWords, type HostCatalogRow, type HostReachView } from '../../../../shared/hostCatalog'

const COLLAPSED_KEY = 'sidebar-host-catalog-collapsed'

function readCollapsed(): Set<string> {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
        return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [])
    } catch {
        return new Set()
    }
}

function rowState(row: HostCatalogRow): { dot: string; words: string } {
    if (row.awaitingInput) return { dot: 'bg-amber-400', words: 'Waiting for you' }
    if (row.state === 'busy') return { dot: 'bg-sky-400', words: 'Working' }
    if (row.state === 'exited') return { dot: 'bg-gray-600', words: 'Exited' }
    if (row.state === 'starting') return { dot: 'border border-gray-400', words: 'Starting' }
    return { dot: 'border border-gray-500', words: 'Idle' }
}

function whyNotHere(row: HostCatalogRow, host: HostReachView): string {
    const hostName = host.name
    if (host.passedOn) return `Runs on ${hostName}; this Mac knows it through another Mac and does not reach ${hostName} itself — open it there.`
    if (row.from) return `Opened on ${hostName} by ${row.from} — open it on ${row.from}, or in CLI Manager on ${hostName}.`
    return `Held by CLI Manager on ${hostName}, outside its terminal daemon — open it there.`
}

/**
 * Decision 0030: other Macs' sessions this Mac cannot open — held by that Mac's app, or opened there by a third Mac —
 * as read-only rows from the last list each host gave, and a host that does not answer, with Retry. Sessions this Mac
 * does open from a host stay in the list above, marked with the host.
 */
export function SidebarHostCatalog({ fontSize }: { fontSize: number }) {
    const hosts = useHostCatalogHosts().filter((host) => host.rows.length > 0 || host.unreachable)
    const [collapsed, setCollapsed] = useState(readCollapsed)
    if (!hosts.length) return null
    const toggle = (hostId: string): void => {
        setCollapsed((before) => {
            const next = new Set(before)
            if (!next.delete(hostId)) next.add(hostId)
            localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]))
            return next
        })
    }
    return (
        <div data-sidebar-host-catalog className="border-t border-white/10 px-2 pt-2 pb-1 flex-shrink-0 max-h-[35%] overflow-y-auto">
            <div className="px-2 pb-1 text-[10px] font-semibold tracking-wide text-gray-500">OTHER MACS</div>
            {hosts.map((host) => (
                <HostGroup key={host.hostId} host={host} collapsed={collapsed.has(host.hostId)} onToggle={() => toggle(host.hostId)} fontSize={fontSize} />
            ))}
        </div>
    )
}

function HostGroup({ host, collapsed, onToggle, fontSize }: { host: HostReachView; collapsed: boolean; onToggle: () => void; fontSize: number }) {
    const [asking, setAsking] = useState(false)
    const retry = async (): Promise<void> => {
        setAsking(true)
        try {
            await retryHostCatalog()
        } finally {
            setAsking(false)
        }
    }
    return (
        <div data-host-catalog-host={host.hostId} data-host-passed-on={host.passedOn ? 'true' : undefined} data-host-unreachable={host.unreachable ? 'true' : undefined} className="mb-1">
            <button
                type="button"
                onClick={onToggle}
                aria-expanded={!collapsed}
                disabled={!host.rows.length}
                className="w-full flex items-center gap-1 min-w-0 rounded px-1 py-0.5 text-xs text-gray-300 hover:bg-white/5 disabled:hover:bg-transparent"
                title={host.rows.length ? `${host.rows.length} session${host.rows.length === 1 ? '' : 's'} on ${host.name} this Mac does not open` : host.name}
            >
                {host.rows.length ? (collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />) : <span className="w-3" />}
                <Server size={12} className={host.unreachable ? 'text-gray-500' : 'text-teal-300'} aria-hidden />
                <span className="truncate">{host.name}</span>
                {host.rows.length > 0 && <span className="text-gray-500 shrink-0">({host.rows.length})</span>}
            </button>
            {host.unreachable && (
                <div className="flex items-center gap-2 pl-6 pr-1 min-w-0">
                    <span data-host-unreachable-label className="truncate min-w-0 text-[10px] text-gray-500" title={cannotReachWords(host.name, host.asOf)}>
                        {host.asOf !== null ? `Can't reach · as of ${asOfWords(host.asOf)}` : "Can't reach"}
                    </span>
                    <button
                        type="button"
                        data-host-retry
                        disabled={asking}
                        onClick={() => void retry()}
                        className="ml-auto shrink-0 rounded border border-white/15 px-1 text-[10px] text-gray-300 hover:bg-white/10 disabled:opacity-50"
                    >
                        {asking ? 'Trying…' : 'Retry'}
                    </button>
                </div>
            )}
            {!collapsed && host.rows.map((row) => <CatalogRow key={row.id} row={row} host={host} fontSize={fontSize} />)}
        </div>
    )
}

function CatalogRow({ row, host, fontSize }: { row: HostCatalogRow; host: HostReachView; fontSize: number }) {
    const [open, setOpen] = useState(false)
    const state = rowState(row)
    return (
        <div data-host-catalog-row={row.id} className={clsx('pl-5 pr-1', host.unreachable && 'opacity-60')}>
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
                title={`${row.name} — ${state.words} on ${host.name}${host.unreachable ? ` (${cannotReachWords(host.name, host.asOf)})` : ''}. Read only here.`}
                className="w-full flex flex-col items-stretch rounded px-1 py-0.5 text-left hover:bg-white/5"
            >
                <span className="flex items-center gap-2 min-w-0">
                    <span aria-hidden className={`w-1.5 h-1.5 rounded-full shrink-0 ${state.dot}`} />
                    <span className="truncate text-gray-400" style={{ fontSize: `${fontSize}px` }}>{row.name}</span>
                    {row.from && <span className="shrink-0 text-[10px] text-gray-500">from {row.from}</span>}
                </span>
                {row.lastLine && <span data-host-catalog-line className="pl-3.5 truncate text-[10px] text-gray-500">{row.lastLine}</span>}
            </button>
            {open && (
                <div data-host-catalog-note className="ml-4 mb-1 rounded border border-white/10 bg-white/5 px-2 py-1 text-[10px] leading-4 text-gray-300">
                    {whyNotHere(row, host)}
                </div>
            )}
        </div>
    )
}
