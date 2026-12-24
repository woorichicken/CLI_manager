import { useMemo, useState } from 'react'
import { ArrowUpRight, Check, Copy } from 'lucide-react'
import type { MemoryKnown, RecordingState, ResourceEvent, ResourcesAtView, ResourceUser, ResourceUserKind } from '../../../../shared/resources'
import { momentWords } from './chartMath'
import { cpuWords, endedWords, grewWords, memoryOf, resourcesForAgent } from './forAgent'
import { nobodyWords } from './nowWords'
import type { Shown } from './useResources'

type Order = 'grew' | 'memory' | 'cpu'
type Filter = 'all' | 'sessions' | 'apps'
const BADGES: Record<ResourceUserKind, string> = { session: 'Session', app: 'App', program: 'Program', macos: 'macOS', rest: 'Rest' }
const MEMORY_NOTES: Record<MemoryKnown, string | undefined> = {
    exact: undefined,
    recent: 'Measured within the ten minutes before',
    'at-least': 'What is in memory; what macOS moved to disk for it is not known'
}
const FILTERS: Array<[Filter, string]> = [['all', 'All'], ['sessions', 'Sessions'], ['apps', 'Apps']]
const ROWS_SHOWN = 12
/** Growth worth red: this much, and a good part of what it has. */
const GREW_MUCH_BYTES = 1024 ** 3
const COPIED_MS = 1_500

const BY: Record<Order, (user: ResourceUser) => number> = {
    grew: (user) => user.grewBytes ?? -Infinity,
    memory: (user) => user.memoryBytes ?? -1,
    cpu: (user) => user.cpuPercent ?? -1
}

export function usersShown(users: ResourceUser[], filter: Filter, order: Order): ResourceUser[] {
    return users
        .filter((user) => filter === 'all' || (filter === 'sessions') === (user.kind === 'session'))
        .sort((a, b) => BY[order](b) - BY[order](a) || BY.memory(b) - BY.memory(a))
}

interface WhoUsedItProps {
    shown: Shown<ResourcesAtView>
    moment: number | null
    recording: RecordingState | null
    events: ResourceEvent[]
    otherMac: boolean
    /** Sessions that can be shown here now. */
    openSessions: ReadonlySet<string>
    onShowSession: (id: string) => void
    onNow: () => void
}

export function WhoUsedIt({ shown, moment, recording, events, otherMac, openSessions, onShowSession, onNow }: WhoUsedItProps) {
    const [filter, setFilter] = useState<Filter>('all')
    const [order, setOrder] = useState<Order>('grew')
    const [whole, setWhole] = useState(false)
    const [copied, setCopied] = useState(false)
    const view = shown.value
    const users = useMemo(() => usersShown(view?.users ?? [], filter, order), [view, filter, order])
    const rows = whole ? users : users.slice(0, ROWS_SHOWN)
    const grew = growthWords(view)

    const copy = async (): Promise<void> => {
        if (!view) return
        await navigator.clipboard.writeText(resourcesForAgent(view, events, otherMac))
        setCopied(true)
        setTimeout(() => setCopied(false), COPIED_MS)
    }

    return (
        <section className="bg-[#1e1e20] border border-white/10 rounded-lg py-2 min-w-0 min-h-[420px]" aria-label="Who was using it" data-resource-users data-at={view?.at ?? undefined}>
            <div className="px-3 pb-1 flex items-center gap-2 flex-wrap">
                <h3 className="text-xs text-gray-200" data-resource-users-title>{moment === null ? 'Who is using it now' : `Who was using it at ${momentWords(view?.at ?? moment)}`}</h3>
                {moment !== null && <button onClick={onNow} data-resource-now className="text-[11px] text-blue-300 hover:underline">Back to now</button>}
                <span className="ml-auto" />
                <div className="flex rounded border border-white/10 overflow-hidden" role="group" aria-label="Show">
                    {FILTERS.map(([id, label]) => <button key={id} onClick={() => setFilter(id)} aria-pressed={filter === id} data-resource-filter={id} className={`px-2 py-1 text-[11px] ${filter === id ? 'bg-white/10 text-gray-100' : 'text-gray-500 hover:text-gray-300'}`}>{label}</button>)}
                </div>
                <button onClick={() => void copy()} disabled={!view || view.at === null} data-resource-copy className="text-[11px] text-gray-300 border border-white/10 rounded px-2 py-1 flex items-center gap-1 hover:bg-white/5 disabled:opacity-40">
                    {copied ? <Check size={11} /> : <Copy size={11} />}{copied ? 'Copied' : 'Copy for agent'}
                </button>
            </div>
            {shown.problem && <p className="px-3 py-2 text-[11px] text-amber-300">{shown.problem}</p>}
            {!view && !shown.problem && <p className="px-3 py-2 text-[11px] text-gray-500">Reading…</p>}
            {view?.at === null && <p className="px-3 py-2 text-[11px] text-gray-500" data-resource-users-empty>{nobodyWords(moment, recording)}</p>}
            {view && view.at !== null && (
                <div>
                    <table className="w-full text-xs tabular-nums table-fixed">
                        <colgroup><col /><col className="w-[22%]" /><col className="w-14" /><col className="w-20" /><col className="w-40" /></colgroup>
                        <thead>
                            <tr className="text-[11px] text-gray-500">
                                <th className="text-left font-normal py-1.5 pl-3">Name</th>
                                <th className="text-left font-normal">What runs in it</th>
                                <SortHead id="cpu" label="CPU" order={order} onOrder={setOrder} title="Percent of one core, averaged over the minute" />
                                <SortHead id="memory" label="Memory" order={order} onOrder={setOrder} title="«+»: at least this — a macOS program whose full memory is not known. «~»: measured within ten minutes before" />
                                <SortHead id="grew" label={grew} order={order} onOrder={setOrder} className="pr-3" />
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((user) => <UserRow key={`${user.kind}:${user.key}`} user={user} onShow={user.kind === 'session' && openSessions.has(user.key) ? () => onShowSession(user.key) : null} />)}
                        </tbody>
                    </table>
                    {rows.length === 0 && <p className="px-3 py-2 text-[11px] text-gray-500">None in this list.</p>}
                    {users.length > ROWS_SHOWN && <button onClick={() => setWhole(!whole)} data-resource-more className="px-3 pt-1.5 text-[11px] text-gray-400 hover:text-gray-200">{whole ? 'Show fewer' : `Show all ${users.length}`}</button>}
                </div>
            )}
        </section>
    )
}

const HOUR_MS = 3_600_000

function growthWords(view: ResourcesAtView | null): string {
    if (!view?.at || !view.grewSince) return 'Grew'
    return view.at - view.grewSince >= HOUR_MS * 0.95 ? 'Grew in the hour before' : `Grew since ${momentWords(view.grewSince)}`
}

function SortHead({ id, label, order, onOrder, title, className = '' }: { id: Order; label: string; order: Order; onOrder: (order: Order) => void; title?: string; className?: string }) {
    const on = order === id
    return (
        <th className={`text-right font-normal whitespace-nowrap ${className}`} aria-sort={on ? 'descending' : undefined}>
            <button onClick={() => onOrder(id)} data-resource-sort={id} title={title} className={`hover:text-gray-300 ${on ? 'text-gray-300' : ''}`}>{label}{on ? ' ↓' : ''}</button>
        </th>
    )
}

function UserRow({ user, onShow }: { user: ResourceUser; onShow: (() => void) | null }) {
    const much = (user.grewBytes ?? 0) >= GREW_MUCH_BYTES
    const inside = user.processes === 0 ? endedWords(user) : user.kind === 'session' ? [user.workspace, user.programs].filter(Boolean).join(' · ') : user.kind === 'rest' ? `${user.processes} small programs` : user.kind === 'macos' ? `part of macOS${user.processes > 1 ? ` ×${user.processes}` : ''}` : `${user.processes} process${user.processes === 1 ? '' : 'es'}`
    return (
        <tr className="border-t border-white/5" data-resource-user={user.key} data-kind={user.kind}>
            <td className="py-1.5 pl-3 pr-2 text-gray-200">
                <span className="flex items-center min-w-0">
                    <span className={`text-[10px] px-1 mr-1.5 rounded shrink-0 ${user.kind === 'session' ? 'bg-blue-400/15 text-blue-300' : 'bg-white/5 text-gray-400'}`}>{BADGES[user.kind]}</span>
                    {onShow
                        ? <button onClick={onShow} className="truncate hover:underline text-left" title={`${user.name} — go to this session`}>{user.name}<ArrowUpRight size={11} className="inline ml-0.5 text-gray-500" /></button>
                        : <span className="truncate" title={user.name}>{user.name}</span>}
                </span>
            </td>
            <td className="text-gray-500 truncate pr-2" title={inside}>{inside}</td>
            <td className="text-right text-gray-300" title={user.cpuPeakPercent === null ? 'Not measured yet' : `Busiest 15 seconds: ${cpuWords(user.cpuPeakPercent)}`}>{cpuWords(user.cpuPercent)}</td>
            <td className="text-right text-gray-200" title={MEMORY_NOTES[user.memoryKnown]}>{memoryOf(user)}</td>
            <td className={`text-right pr-3 ${much ? 'text-red-300 font-medium' : 'text-gray-500'}`}>{much ? '▲ ' : ''}{grewWords(user.grewBytes)}</td>
        </tr>
    )
}
