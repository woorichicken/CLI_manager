import type { ReactNode } from 'react'
import type { SystemInfo } from '../../../../shared/types'
import { diskWords, LOW_DISK_BYTES, memoryWords, type ResourceHistoryView, type ResourcesNow, type ResourceTotals } from '../../../../shared/resources'
import { tilesNow } from './nowWords'

interface ResourceTilesProps {
    now: ResourcesNow | null
    /** This Mac only: what is read when the page comes to the front, also with no recording. */
    info: SystemInfo | null
    history: ResourceHistoryView | null
    /** Four in a row, or two and two. */
    wide: boolean
}

/** Free disk against the first of the range: worth a word from a gigabyte on. */
const DISK_CHANGE_BYTES = 1000 ** 3

/** `now`: the same reading as the tile's large number; with no recording that is known by its words only, and nothing is compared. */
function diskChange(history: ResourceHistoryView | null, now: ResourceTotals | null): string | null {
    const first = history?.points.find((point) => point.diskFreeBytes !== null)
    if (!first || !now) return null
    const change = now.disk.freeBytes - first.diskFreeBytes!
    if (Math.abs(change) < DISK_CHANGE_BYTES) return null
    const hours = (now.at - first.at) / 3_600_000
    const since = hours >= 36 ? `${Math.round(hours / 24)} days ago` : hours >= 0.95 ? `${Math.round(hours)} h ago` : `${Math.max(1, Math.round(hours * 60))} min ago`
    return `${diskWords(Math.abs(change))} ${change < 0 ? 'less' : 'more'} than ${since}`
}

export function ResourceTiles({ now, info, history, wide }: ResourceTilesProps) {
    const memory = now?.now?.memory
    const disk = now?.now?.disk
    const short = memory !== undefined && memory.pressure !== 'normal'
    const { cpuPercent, corePercents, sessions } = tilesNow(now, info)
    const { total, agents, working, waiting, unseen, memoryBytes } = sessions ?? { total: 0, agents: 0, working: 0, waiting: 0, unseen: 0, memoryBytes: 0 }
    return (
        <div className={`grid gap-2 ${wide ? 'grid-cols-4' : 'grid-cols-2'}`} data-system-monitor-meters>
            <Tile name="cpu" label="CPU now" value={cpuPercent === null ? '—' : `${Math.round(cpuPercent)}%`} detail={info?.cpu.coreSummary ?? (now?.now ? `${now.now.cores} cores` : info ? `${info.cpu.count} cores` : '')}>
                {corePercents && corePercents.length > 0 && <CoreBars values={corePercents} />}
            </Tile>
            {memory ? (
                <Tile
                    name="memory" label="Memory in use now" bad={short} value={`${memoryWords(memory.inUseBytes)} of ${Math.round(memory.totalBytes / 1024 ** 3)} GB`}
                    detail={memory.movedToDiskBytes > 0 ? `${short ? '▲ ' : ''}${memoryWords(memory.movedToDiskBytes)} moved to disk` : 'Nothing moved to disk'}
                    title={`What programs and macOS hold, in memory, compressed or moved to disk — it can be more than the Mac has.\nmacOS's own pressure level: ${memory.pressure}. ${memoryWords(memory.compressedBytes)} is taken by compressed memory.`}
                />
            ) : (
                <Tile name="memory" label="Memory" value={info ? `${info.memory.usedGB} of ${info.memory.totalGB} GB` : '—'} detail={info ? 'With what macOS keeps for reuse' : ''} title="Without the recording only the filled part is known. A full one is normal on a Mac: macOS uses free memory to keep files at hand." />
            )}
            <Tile
                name="disk" label="Free disk" bad={disk !== undefined && disk.freeBytes < LOW_DISK_BYTES}
                value={disk ? `${diskWords(disk.freeBytes)} of ${diskWords(disk.totalBytes)}` : info ? `${info.disk.available} of ${info.disk.total}` : '—'}
                detail={diskChange(history, now?.now ?? null) ?? (info ? `${info.disk.used} used` : disk ? `${diskWords(disk.totalBytes - disk.freeBytes)} used` : '')}
            />
            <Tile
                name="sessions" label="Sessions" value={agents ? `${agents} agent${agents === 1 ? '' : 's'} running` : !sessions ? '—' : `${total} session${total === 1 ? '' : 's'}`}
                title={`${total} session${total === 1 ? '' : 's'}${unseen ? `\n${unseen} with no screen here: whether ${unseen === 1 ? 'it works' : 'they work'} is not known` : ''}`}
                detail={(
                    <>
                        <span className="sr-only" data-system-monitor-total>{total}</span>
                        {sessions && (
                            <span data-system-monitor="activity">
                                <span className={working ? 'text-blue-300' : undefined} data-system-monitor-working={working}>{working} working</span>{' · '}
                                <span className={waiting ? 'text-amber-300' : undefined} data-system-monitor-waiting={waiting}>{waiting} waiting</span>
                                {unseen > 0 && <span data-system-monitor-unseen={unseen}>{` · ${unseen} not known`}</span>}
                            </span>
                        )}
                        {memoryBytes > 0 && ` · ${memoryWords(memoryBytes)} together`}
                    </>
                )}
            />
        </div>
    )
}

interface TileProps { name: string; label: string; value: string; detail: ReactNode; bad?: boolean; title?: string; children?: ReactNode }

function Tile({ name, label, value, detail, bad, title, children }: TileProps) {
    return (
        <div className={`min-w-0 px-3 py-2 bg-[#1e1e20] border rounded-lg ${bad ? 'border-red-400/40' : 'border-white/10'}`} data-system-monitor={name} data-bad={bad ? 'true' : undefined} title={title}>
            <div className="text-[11px] text-gray-500">{label}</div>
            <div className="flex items-end gap-3">
                <div className="text-base text-gray-100 font-medium truncate" data-system-monitor-value>{value}</div>
                {children}
            </div>
            <div className={`text-[11px] truncate ${bad ? 'text-red-300' : 'text-gray-500'}`} data-system-monitor-detail>{detail}</div>
        </div>
    )
}

/** One thin bar per core, tallest = busiest, so a single pegged core shows even when the total looks calm (fb-1129 2eef9f1a). */
function CoreBars({ values }: { values: number[] }) {
    return (
        <div className="flex items-end gap-px h-5 flex-1 min-w-0 max-w-[120px] ml-auto" data-system-monitor-cores={values.length} title={values.map((value, index) => `Core ${index + 1}: ${value}%`).join('\n')}>
            {values.map((value, index) => (
                <div key={index} className="flex-1 h-full bg-white/5 rounded-[1px] flex items-end overflow-hidden" data-system-monitor-core={index}>
                    <div className={`w-full ${value >= 90 ? 'bg-red-500' : value >= 70 ? 'bg-yellow-500' : 'bg-blue-500'}`} style={{ height: `${Math.max(Math.min(value, 100), 4)}%` }} data-core-percent={value} />
                </div>
            ))}
        </div>
    )
}
