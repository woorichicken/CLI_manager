import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { SystemInfo } from '../../../shared/types'
import { RESOURCE_RANGES, type RecordingInfo, type ResourceRange } from '../../../shared/resources'
import { usePageTabFocus } from '../hooks/usePageTabFocus'
import { usePageTabEscape } from '../hooks/usePageTabEscape'
import { requestSettingsTab } from '../utils/openSettings'
import { StatusPanelSection } from './StatusPanelSection'
import { MacPicker } from './SystemMonitor/MacPicker'
import { ResourceChart } from './SystemMonitor/ResourceChart'
import { ResourceTiles } from './SystemMonitor/ResourceTiles'
import { WhatHappened } from './SystemMonitor/WhatHappened'
import { WhoUsedIt } from './SystemMonitor/WhoUsedIt'
import { momentWords } from './SystemMonitor/chartMath'
import { useElementWidth } from './SystemMonitor/useElementWidth'
import { nowOf, useHistory, useMacs, useUsersAt } from './SystemMonitor/useResources'

const RANGES = Object.keys(RESOURCE_RANGES) as ResourceRange[]
const DEFAULT_RANGE: ResourceRange = '24h'
/** All that is kept. */
const WHOLE_RANGE: ResourceRange = '7d'
/** Widths of the page itself. */
const TILES_IN_A_ROW = 700
const SIDE_BY_SIDE = 860
/** Kept while the app runs: the tab comes back as it was left. */
let lastRange: ResourceRange = DEFAULT_RANGE
let lastMac: string | null = null

interface SystemMonitorPageProps {
    /** in front of the sessions; behind, the page reads nothing (no resources, no status command) */
    active: boolean
    /** Esc: back to the session tab (the tab stays in the row) */
    onBack: () => void
    openSessions: ReadonlySet<string>
    onShowSession: (id: string) => void
}

/**
 * The System Monitor tab (fb-1203 b5891d5d; daddd097 · 88df2b7c): when something went wrong on this Mac or another of its
 * group, and who used it then. Recording goes on in main (decision 0038); this page only reads, and only while in front.
 */
export function SystemMonitorPage({ active, onBack, openSessions, onShowSession }: SystemMonitorPageProps) {
    const root = useRef<HTMLDivElement>(null)
    usePageTabFocus(root, active)
    usePageTabEscape(root, active, onBack)
    return (
        <div
            ref={root}
            tabIndex={-1}
            data-system-monitor-page
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            {active && <SystemMonitorBody openSessions={openSessions} onShowSession={onShowSession} />}
        </div>
    )
}

function SystemMonitorBody({ openSessions, onShowSession }: Pick<SystemMonitorPageProps, 'openSessions' | 'onShowSession'>) {
    const [panel, width] = useElementWidth<HTMLDivElement>()
    const [refreshKey, setRefreshKey] = useState(0)
    const [range, setRange] = useState(lastRange)
    const [chosen, setChosen] = useState(lastMac)
    const [moment, setMoment] = useState<number | null>(null)
    const { macs, now } = useMacs(refreshKey)
    const { info, loading } = useSystemInfo(refreshKey, nowOf(now, null).value?.now != null)
    const history = useHistory(chosen, range, refreshKey)
    const users = useUsersAt(chosen, moment, refreshKey)
    const current = nowOf(now, chosen)
    const mac = macs.find((one) => one.id === chosen)
    const here = chosen === null

    useEffect(() => { lastRange = range }, [range])
    useEffect(() => { lastMac = chosen }, [chosen])
    // a Mac taken out of the list
    useEffect(() => { if (macs.length && !mac) setChosen(null) }, [macs, mac])
    const chooseRange = (next: ResourceRange): void => {
        setRange(next)
        if (moment !== null && moment < Date.now() - RESOURCE_RANGES[next]) setMoment(null)
    }
    const chooseMac = (id: string | null): void => {
        setChosen(id)
        setMoment(null)
    }

    const recorded = useMemo(() => history.value?.points.some((point) => point.cpuPercent !== null) ?? false, [history.value])
    const recording = history.value?.recording ?? current.value?.recording ?? null
    const stale = !here && (history.problem ?? current.problem)
    const shownOf = history.value ? history.readAt : current.value && current.readAt

    return (
        <>
            <div className="shrink-0 px-4 pt-3 flex items-center gap-2 flex-wrap">
                <MacPicker macs={macs} now={now} chosen={chosen} onChoose={chooseMac} />
                <span className="ml-auto" />
                <div className="flex rounded border border-white/10 overflow-hidden" role="group" aria-label="Range">
                    {RANGES.map((id) => <button key={id} onClick={() => chooseRange(id)} aria-pressed={range === id} data-resource-range={id} className={`px-2 py-1 text-[11px] ${range === id ? 'bg-white/10 text-gray-100' : 'text-gray-500 hover:text-gray-300'}`}>{id}</button>)}
                </div>
                <button onClick={() => setRefreshKey((key) => key + 1)} disabled={loading} className="p-1.5 hover:bg-white/10 rounded transition-colors disabled:opacity-50" title="Refresh" aria-label="Refresh" data-system-monitor-refresh>
                    <RefreshCw size={12} className={`text-gray-400 ${loading ? 'animate-spin' : ''}`} />
                </button>
            </div>
            <div className="flex-1 min-h-0 overflow-auto px-4 pb-4 pt-3">
                <div ref={panel} className="space-y-3" data-system-monitor-panel>
                    {stale && (
                        <p className="px-3 py-2 text-xs text-amber-200 bg-amber-500/10 border border-amber-500/20 rounded" data-resource-stale>
                            {stale}{shownOf ? ` What it answered at ${momentWords(shownOf)} is shown.` : ''}
                        </p>
                    )}
                    {!(stale && !current.value) && <ResourceTiles now={current.value} info={here ? info : null} history={history.value} wide={width >= TILES_IN_A_ROW} />}
                    {!(stale && !history.value) && (
                        <>
                            <div className="bg-[#1e1e20] border border-white/10 rounded-lg p-4">
                                {recorded && history.value
                                    ? <ResourceChart history={history.value} moment={moment} onChoose={setMoment} />
                                    : <NoHistory reading={!history.value} recording={recording} here={here} range={range} onWhole={() => chooseRange(WHOLE_RANGE)} />}
                                {recorded && recording && <RecordingNote recording={recording} here={here} />}
                            </div>
                            {recorded && (
                                <div className={`grid gap-3 items-start ${width >= SIDE_BY_SIDE ? 'grid-cols-[290px_minmax(0,1fr)]' : 'grid-cols-1'}`} data-side-by-side={width >= SIDE_BY_SIDE ? 'true' : undefined}>
                                    <WhatHappened history={history.value} moment={moment} onChoose={setMoment} />
                                    <WhoUsedIt shown={users} moment={moment} recording={recording?.state ?? null} events={history.value?.events ?? []} otherMac={!here} openSessions={openSessions} onShowSession={onShowSession} onNow={() => setMoment(null)} />
                                </div>
                            )}
                        </>
                    )}
                    {/* always mounted: it says whether a status command is set. The queues are this Mac's. */}
                    <Queues refreshKey={refreshKey} shown={here} />
                    {here && info && (
                        <p className="text-[11px] text-gray-500 px-1" data-system-monitor="uptime">
                            <span>Uptime</span> <span>{info.uptime.formatted}</span>{info.battery ? ` · Battery ${info.battery.percent}%, ${batteryWords(info.battery)}` : ''}
                        </p>
                    )}
                </div>
            </div>
        </>
    )
}

/** Read when the page opens, on Refresh, and when the recording stops: from then on the tiles show this. */
function useSystemInfo(refreshKey: number, recorded: boolean): { info: SystemInfo | null; loading: boolean } {
    const [info, setInfo] = useState<SystemInfo | null>(null)
    const [loading, setLoading] = useState(true)
    const [stops, setStops] = useState(0)
    const wasRecorded = useRef(false)
    useEffect(() => {
        if (wasRecorded.current && !recorded) setStops((count) => count + 1)
        wasRecorded.current = recorded
    }, [recorded])
    useEffect(() => {
        let alive = true
        setLoading(true)
        window.api.getSystemInfo()
            .then((read) => { if (alive) setInfo(read) })
            .catch((error) => console.error('Failed to get system info:', error))
            .finally(() => { if (alive) setLoading(false) })
        return () => { alive = false }
    }, [refreshKey, stops])
    return { info, loading }
}

function Queues({ refreshKey, shown }: { refreshKey: number; shown: boolean }) {
    const [configured, setConfigured] = useState(false)
    const onConfiguredChange = useCallback((next: boolean) => setConfigured(next), [])
    return (
        <div className={configured && shown ? 'bg-[#1e1e20] border border-white/10 rounded-lg overflow-hidden [&>[data-status-panel]]:border-t-0' : 'hidden'} data-system-monitor-queues>
            <StatusPanelSection refreshKey={refreshKey} onConfiguredChange={onConfiguredChange} />
        </div>
    )
}

const PROBLEMS: Partial<Record<RecordingInfo['state'], string>> = {
    'disk-full': 'The disk is almost full, so nothing more is recorded until there is room.',
    failed: 'Nothing can be recorded right now. It is tried again by itself.'
}

function RecordingNote({ recording, here }: { recording: RecordingInfo; here: boolean }) {
    const problem = PROBLEMS[recording.state] ?? (recording.state === 'off' ? 'Recording is off.' : null)
    if (!problem) return null
    return <p className="pt-2 text-[11px] text-amber-300" data-resource-recording={recording.state}>{problem}{recording.state === 'off' && here && <TurnOn />}</p>
}

function TurnOn() {
    return <button onClick={() => requestSettingsTab('general')} className="ml-2 text-blue-300 hover:underline">Settings › General</button>
}

interface NoHistoryProps { reading: boolean; recording: RecordingInfo | null; here: boolean; range: ResourceRange; onWhole: () => void }

const FIRST_MINUTE = 'The first minute shows here when it is over.'
const WHY_NOTHING: Partial<Record<RecordingInfo['state'], string>> = { ...PROBLEMS, off: 'Recording is off.', starting: FIRST_MINUTE, on: FIRST_MINUTE }

function NoHistory({ reading, recording, here, range, onWhole }: NoHistoryProps) {
    const state = recording?.state
    if (!reading && recording?.since && range !== WHOLE_RANGE) return (
        <div className="h-[180px] flex flex-col items-center justify-center text-center gap-1" data-resource-empty={state} data-resource-earlier>
            <p className="text-sm text-gray-300">Nothing was recorded in the last {range}</p>
            <p className="text-xs text-gray-500 max-w-md">{WHY_NOTHING[recording.state]}{state === 'off' && here && <TurnOn />}</p>
            <button onClick={onWhole} data-resource-show-whole className="mt-1 text-xs text-gray-200 border border-white/10 rounded px-2.5 py-1 hover:bg-white/5">Show {WHOLE_RANGE} — kept from {momentWords(recording.since)} on</button>
        </div>
    )
    const [title, detail] = reading ? ['Reading…', '']
        : state === 'off' ? ['The resource history is off', 'Turn on «Keep a Resource History» to see later what happened when.']
        : state === 'unavailable' ? ['No history here', 'This build of CLI Manager can\'t record one (macOS only).']
        : state && PROBLEMS[state] ? ['No history yet', PROBLEMS[state]!]
        : ['Recording has just started', `${FIRST_MINUTE} From then on, pick any moment of the last 7 days to see who was using the Mac.`]
    return (
        <div className="h-[180px] flex flex-col items-center justify-center text-center gap-1" data-resource-empty={reading ? 'reading' : state ?? 'none'}>
            <p className="text-sm text-gray-300">{title}</p>
            <p className="text-xs text-gray-500 max-w-md">{detail}{state === 'off' && here && <TurnOn />}</p>
        </div>
    )
}

function batteryWords(battery: NonNullable<SystemInfo['battery']>): string {
    if (battery.status === 'charging') return 'charging'
    if (battery.status === 'charged') return 'fully charged'
    return battery.powerSource === 'AC' ? 'on AC power' : 'on battery'
}
