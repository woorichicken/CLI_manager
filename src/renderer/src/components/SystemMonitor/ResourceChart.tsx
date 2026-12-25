import { useMemo, type KeyboardEvent, type PointerEvent } from 'react'
import { diskWords, memoryWords, type ResourceGapWhy, type ResourceHistoryView, type ResourcePoint } from '../../../../shared/resources'
import { eventMoment, markedOnChart, momentWords, niceMax, pointIndexAt, pointMoment, runsOf, tickWords, timeTicks } from './chartMath'
import { useElementWidth } from './useElementWidth'

const LEFT = 150
const LEFT_NARROW = 132
const NARROW = 620
const RIGHT = 14
const TOP = 34
const LANE = 66
const LANE_GAP = 26
const HEIGHT = TOP + 3 * LANE + 2 * LANE_GAP + 40
const BOTTOM = HEIGHT - 22
const MARK_REACH_PX = 8
const COARSE_KEY_STEPS = 10
const GIB = 1024 ** 3
const GB = 1000 ** 3
const LINE = '#338ced'
const WHY_EMPTY: Record<ResourceGapWhy, string> = {
    'app-closed': 'CLI Manager was closed', 'recording-off': 'Recording was off', 'recorder-failed': 'Recording had stopped',
    'asleep-or-paused': 'The Mac was asleep, or recording paused', 'before-first-record': 'Before the first record'
}

interface Lane {
    name: string
    note: string
    max: number
    top: string
    value: (point: ResourcePoint) => number | null
    /** Drawn fainter above the line: the highest inside each point. */
    peak?: (point: ResourcePoint) => number | null
}

interface ResourceChartProps {
    history: ResourceHistoryView
    /** null: now. */
    moment: number | null
    onChoose: (moment: number | null) => void
}

const best = (points: ResourcePoint[], of: (point: ResourcePoint) => number | null, pick: (...values: number[]) => number): number | null => {
    const values = points.map(of).filter((value): value is number => value !== null)
    return values.length ? values.reduce((a, b) => pick(a, b)) : null
}

function lanesOf({ points }: ResourceHistoryView): Lane[] {
    const cpuPeak = best(points, (p) => p.cpuPeakPercent, Math.max)
    const swapPeak = best(points, (p) => p.movedToDiskPeakBytes, Math.max) ?? 0
    const diskMost = best(points, (p) => p.diskFreeBytes, Math.max) ?? 0
    const diskLeast = best(points, (p) => p.diskFreeBytes, Math.min)
    const swapMax = Math.max(4, niceMax(swapPeak / GIB))
    const diskMax = niceMax(diskMost / GB)
    return [
        { name: 'CPU', note: cpuPeak === null ? '' : `peak ${Math.round(cpuPeak)}%`, max: 100, top: '100%', value: (p) => p.cpuPercent, peak: (p) => p.cpuPeakPercent },
        { name: 'Moved to disk', note: swapPeak > 0 ? `peak ${memoryWords(swapPeak)}` : 'memory overflow', max: swapMax * GIB, top: `${swapMax} GB`, value: (p) => p.movedToDiskPeakBytes },
        { name: 'Free disk', note: diskLeast === null ? '' : `lowest ${diskWords(diskLeast)}`, max: diskMax * GB, top: `${diskMax >= 1000 ? `${diskMax / 1000} TB` : `${diskMax} GB`}`, value: (p) => p.diskFreeBytes }
    ]
}

/**
 * CPU, memory moved to disk and free disk over the range, on one time line. A moment is picked by a click, by its
 * mark, or with the arrow keys; what happened between two records is left empty.
 */
export function ResourceChart({ history, moment, onChoose }: ResourceChartProps) {
    const [box, width] = useElementWidth<HTMLDivElement>()
    const { points, from, to, gaps } = history
    const left = width < NARROW ? LEFT_NARROW : LEFT
    const plot = Math.max(1, width - left - RIGHT)
    const x = (at: number): number => left + ((Math.min(Math.max(at, from), to) - from) / (to - from)) * plot
    const lanes = useMemo(() => lanesOf(history), [history])
    const marks = useMemo(() => history.events.filter(markedOnChart), [history])
    /** The range moves on while the page is open: a moment picked near its start can fall out of it. */
    const leftBehind = moment !== null && moment < from
    const index = moment === null || leftBehind ? null : pointIndexAt(history, moment)
    const strained = points.filter((point) => point.pressure !== null && point.pressure !== 'normal')
    const pointWidth = (history.stepMs / (to - from)) * plot

    const choose = (at: number): void => onChoose(at >= to - history.stepMs ? null : pointMoment(history, pointIndexAt(history, at)))
    const pick = (event: PointerEvent<SVGSVGElement>): void => {
        const at = event.clientX - event.currentTarget.getBoundingClientRect().left
        if (at < left - MARK_REACH_PX) return
        const mark = marks.map((one) => ({ one, away: Math.abs(x(one.at) - at) })).sort((a, b) => a.away - b.away)[0]
        const onMarks = event.clientY - event.currentTarget.getBoundingClientRect().top < TOP - 8
        if (onMarks && mark && mark.away <= MARK_REACH_PX) return onChoose(eventMoment(mark.one))
        choose(from + ((Math.max(at, left) - left) / plot) * (to - from))
    }
    const onKeyDown = (event: KeyboardEvent): void => {
        if (event.metaKey || event.ctrlKey || event.altKey) return
        const step = event.shiftKey ? COARSE_KEY_STEPS : 1
        const last = points.length - 1
        const current = leftBehind ? 0 : index ?? last
        const next = { ArrowLeft: current - step, ArrowRight: current + step, Home: 0, End: last }[event.key]
        if (next !== undefined) {
            event.preventDefault()
            const at = Math.max(0, Math.min(last, next))
            onChoose(at === last ? null : pointMoment(history, at))
        } else if (event.key === 'Escape' && moment !== null) {
            event.preventDefault()
            onChoose(null)
        }
    }

    const at = moment === null || leftBehind ? null : x(moment)
    const label = moment === null ? '' : momentWords(moment)
    const labelWidth = label.length * 6.4 + 14
    const valueWords = leftBehind ? `${label}: before what is shown` : index === null ? 'Now' : points[index].cpuPercent === null
        ? `${label}: nothing recorded`
        : `${label}: CPU ${Math.round(points[index].cpuPercent!)}%, ${memoryWords(points[index].movedToDiskPeakBytes ?? 0)} moved to disk, ${diskWords(points[index].diskFreeBytes ?? 0)} free`

    return (
        <div
            ref={box}
            role="slider"
            tabIndex={0}
            aria-label="Moment to look at"
            aria-valuemin={0}
            aria-valuemax={points.length - 1}
            aria-valuenow={index ?? points.length - 1}
            aria-valuetext={valueWords}
            onKeyDown={onKeyDown}
            data-resource-chart
            data-moment={moment ?? undefined}
            className="outline-none rounded focus-visible:ring-1 focus-visible:ring-blue-400/60"
        >
            {width > 0 && (
                <svg width={width} height={HEIGHT} className="block cursor-crosshair select-none" onPointerDown={pick} style={{ fontFamily: 'inherit' }}>
                    {gaps.map((gap) => (
                        <g key={gap.from} data-resource-gap={gap.why}>
                            <rect x={x(gap.from)} y={TOP - 6} width={Math.max(1, x(gap.to) - x(gap.from))} height={BOTTOM - TOP + 6} fill="rgba(255,255,255,.03)" />
                            {x(gap.to) - x(gap.from) > 130 && <text x={(x(gap.from) + x(gap.to)) / 2} y={TOP + LANE + 16} textAnchor="middle" fontSize="11" fill="#7d7d82">{WHY_EMPTY[gap.why]}</text>}
                            <title>{`${momentWords(gap.from)} – ${momentWords(gap.to)}: ${WHY_EMPTY[gap.why]}`}</title>
                        </g>
                    ))}
                    {strained.map((point) => (
                        <rect key={point.at} x={x(point.at)} y={TOP + LANE + LANE_GAP - 4} width={Math.max(1, pointWidth)} height={LANE + 4} fill={point.pressure === 'critical' ? 'rgba(235,98,99,.28)' : 'rgba(235,98,99,.14)'} data-resource-pressure={point.pressure} />
                    ))}
                    {marks.map((mark, i) => (
                        <g key={`${mark.at}-${i}`} data-resource-mark={mark.kind}>
                            <path d={`M${x(mark.at) - 5} 8 h10 l-5 8 z`} fill={mark.severe ? '#eb6263' : '#9c9c9c'} />
                            <line x1={x(mark.at)} x2={x(mark.at)} y1={18} y2={BOTTOM} stroke="rgba(255,255,255,.09)" strokeDasharray="3 3" />
                            <title>{`${momentWords(mark.at)} ${mark.title}`}</title>
                        </g>
                    ))}
                    {lanes.map((lane, i) => <LaneShape key={lane.name} lane={lane} y0={TOP + i * (LANE + LANE_GAP)} left={left} right={width - RIGHT} x={(p) => x(p + history.stepMs / 2)} history={history} index={index} />)}
                    {timeTicks(from, to, plot).map((tick) => <text key={tick} x={x(tick)} y={HEIGHT - 6} textAnchor={x(tick) - left < 16 ? 'start' : x(tick) > width - RIGHT - 16 ? 'end' : 'middle'} fontSize="10" fill="#7d7d82">{tickWords(tick, from, to)}</text>)}
                    {at !== null && (
                        <g pointerEvents="none" data-resource-cursor>
                            <line x1={at} x2={at} y1={18} y2={BOTTOM} stroke="#efefef" />
                            <g transform={`translate(${at + 8 + labelWidth > width ? at - 8 - labelWidth : at + 8},4)`}>
                                <rect width={labelWidth} height={18} rx={4} fill="#efefef" />
                                <text x={labelWidth / 2} y={13} textAnchor="middle" fontSize="11" fontWeight={600} fill="#121216">{label}</text>
                            </g>
                        </g>
                    )}
                </svg>
            )}
        </div>
    )
}

interface LaneShapeProps { lane: Lane; y0: number; left: number; right: number; x: (at: number) => number; history: ResourceHistoryView; index: number | null }

function LaneShape({ lane, y0, left, right, x, history, index }: LaneShapeProps) {
    const { points } = history
    const y = (value: number): number => y0 + LANE - (LANE * Math.min(value, lane.max)) / lane.max
    const path = (run: Array<{ at: number; value: number }>): string => run.map(({ at, value }) => `${x(at).toFixed(1)},${y(value).toFixed(1)}`).join(' ')
    const here = index === null ? null : lane.value(points[index])
    return (
        <g data-resource-lane={lane.name}>
            <text x={0} y={y0 + 12} fill="#efefef" fontSize="12">{lane.name}</text>
            <text x={0} y={y0 + 28} fill="#9c9c9c" fontSize="11">{lane.note}</text>
            {[0, 0.5, 1].map((part) => <line key={part} x1={left} x2={right} y1={y0 + LANE * part} y2={y0 + LANE * part} stroke="rgba(255,255,255,.07)" />)}
            <text x={left - 6} y={y0 + 4} textAnchor="end" fill="#7d7d82" fontSize="10">{lane.top}</text>
            <text x={left - 6} y={y0 + LANE + 3} textAnchor="end" fill="#7d7d82" fontSize="10">0</text>
            {lane.peak && runsOf(history, lane.peak).map((run) => <polyline key={run[0].at} points={path(run)} fill="none" stroke={LINE} strokeOpacity={0.4} strokeWidth={1} strokeLinejoin="round" />)}
            {runsOf(history, lane.value).map((run) => (
                <g key={run[0].at} data-resource-run={run.length}>
                    <polygon points={`${x(run[0].at)},${y0 + LANE} ${path(run)} ${x(run[run.length - 1].at)},${y0 + LANE}`} fill={LINE} opacity={0.14} />
                    {run.length > 1 ? <polyline points={path(run)} fill="none" stroke={LINE} strokeWidth={2} strokeLinejoin="round" /> : <circle cx={x(run[0].at)} cy={y(run[0].value)} r={1.5} fill={LINE} />}
                </g>
            ))}
            {here !== null && index !== null && <circle cx={x(points[index].at)} cy={y(here)} r={4.5} fill={LINE} stroke="#1e1e20" strokeWidth={2} />}
        </g>
    )
}
