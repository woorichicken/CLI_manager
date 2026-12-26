import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Gauge, Settings } from 'lucide-react'
import type { UsageList, UsageRow, UsageService } from '../../../shared/usageList'
import { EMPTY_USAGE, readTime, resetText, runsOut, unavailableNote, untilReset, visibleUsage } from '../phone/usageText'

interface UsageIndicatorProps {
    claudeThreshold: number
    codexThreshold: number
    onOpenSettings?: () => void
}

function colorFor(percent: number, threshold: number): string {
    if (percent >= 95) return 'text-red-400'
    if (threshold > 0 && percent >= threshold) return 'text-amber-400'
    return 'text-gray-400'
}

function BarReading({ name, row, threshold }: { name: string; row?: UsageRow; threshold: number }) {
    if (!row) return null
    return (
        <span className="flex min-w-0 items-center gap-1.5">
            <span className="text-gray-500 max-w-24 truncate" title={row.label}>{name}{row.label && ` ${row.label}`}</span>
            {row.windows.map((limit, i) => (
                <span key={i}
                    className={`truncate font-mono ${colorFor(limit.usedPercent, threshold)}`}
                    title={`${limit.label} · ${resetText(limit.resetsAt) ?? 'reset time unknown'}`}
                >
                    {limit.label} {Math.round(limit.usedPercent)}%
                </span>
            ))}
        </span>
    )
}

function ServiceRows({ service, threshold }: { service: UsageService; threshold: number }) {
    return (
        <div className="px-3 py-2 border-b border-white/5 last:border-0">
            <div className="mb-1 text-[10px] text-gray-500 break-words">{service.name}</div>
            {service.rows.map((row, index) => {
                const warning = runsOut(row.runsOutAt)
                return (
                    <div key={index}>
                        {row.windows.map((limit, i) => (
                            <div key={i} className="flex items-center gap-2 py-0.5">
                                <span title={row.label ?? limit.label} className={`w-14 truncate ${row.active ? 'text-blue-300' : 'text-gray-300'}`}>
                                    {row.label ?? limit.label}
                                </span>
                                {row.label && <span title={limit.label} className="text-[10px] text-gray-500 max-w-12 truncate">{limit.label}</span>}
                                <span className="flex-1 h-1.5 rounded bg-white/10 overflow-hidden">
                                    <span className="block h-full bg-blue-400" style={{ width: `${limit.usedPercent}%` }} />
                                </span>
                                <span className={`w-8 text-right font-mono ${colorFor(limit.usedPercent, threshold)}`}>{Math.round(limit.usedPercent)}%</span>
                                <span className="w-16 text-right text-[10px] text-gray-500">{untilReset(limit.resetsAt)}</span>
                            </div>
                        ))}
                        {warning && <div className="pl-16 text-[10px] text-amber-400">{warning}</div>}
                    </div>
                )
            })}
        </div>
    )
}

function UsagePopover({ claudeThreshold, codexThreshold, onOpenSettings }: UsageIndicatorProps) {
    const [reply, setList] = useState<UsageList | null>(null)
    const [failed, setFailed] = useState(false)
    useEffect(() => {
        void window.api.getUsageList().then(setList, () => setFailed(true))
    }, [])

    const list = visibleUsage(reply)
    return (
        <div className="flex flex-col max-h-[calc(100vh-40px)] bg-[#252526] border border-white/10 rounded-lg shadow-xl text-xs">
            <div className="flex items-center gap-2 px-3 py-2 border-b border-white/10">
                <span className="font-medium text-gray-200">Usage</span>
                <span className="flex-1 text-[10px] text-gray-500">{!list && !failed ? 'Reading…' : readTime(list)}</span>
                <button type="button" aria-label="Usage alert settings" onClick={onOpenSettings} className="-m-1 p-1 text-gray-500 hover:text-gray-200">
                    <Settings size={12} />
                </button>
            </div>
            <div className="overflow-y-auto">
                {failed && <p className="px-3 py-2 text-amber-400">Couldn't read usage.</p>}
                {list?.unavailable && <p className="px-3 py-2 text-amber-400 break-words">{unavailableNote(list)}</p>}
                {list?.services.length === 0 && <p className="px-3 py-2 text-gray-400">{EMPTY_USAGE}</p>}
                {list?.services.map((service, i) => (
                    <ServiceRows key={i} service={service} threshold={service.agent === 'claude' ? claudeThreshold : service.agent === 'codex' ? codexThreshold : 80} />
                ))}
            </div>
        </div>
    )
}

export function UsageIndicator({ claudeThreshold, codexThreshold, onOpenSettings }: UsageIndicatorProps) {
    const [reading, setBar] = useState<UsageList | null>(null)
    const [open, setOpen] = useState(false)
    const trigger = useRef<HTMLButtonElement>(null)
    const popover = useRef<HTMLDivElement>(null)

    useEffect(() => {
        let waiting = true
        const unsubscribe = window.api.onUsageBarUpdate((next) => {
            waiting = false
            setBar(next)
        })
        void window.api.getUsageBar().then((initial) => {
            if (waiting) setBar(initial)
        })
        return () => {
            waiting = false
            unsubscribe()
        }
    }, [])

    const [, setTick] = useState(0)
    useEffect(() => {
        const timer = setInterval(() => setTick((t) => t + 1), 60_000)
        return () => clearInterval(timer)
    }, [])

    useEffect(() => {
        if (!open) return
        popover.current?.focus()
        function outside(event: PointerEvent) {
            const target = event.target as Node
            if (!trigger.current?.contains(target) && !popover.current?.contains(target)) setOpen(false)
        }
        function escape(event: KeyboardEvent) {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            setOpen(false)
            trigger.current?.focus()
        }
        window.addEventListener('pointerdown', outside, true)
        window.addEventListener('keydown', escape, true)
        return () => {
            window.removeEventListener('pointerdown', outside, true)
            window.removeEventListener('keydown', escape, true)
        }
    }, [open])

    const bar = visibleUsage(reading)
    const claude = bar?.services.find(service => service.agent === 'claude')?.rows
    const codex = bar?.services.find(service => service.agent === 'codex')?.rows

    return (
        <>
            <button
                ref={trigger}
                type="button"
                aria-label="Usage"
                aria-haspopup="dialog"
                aria-expanded={open}
                title="Usage"
                className="flex min-w-0 max-w-[70%] items-center gap-2 whitespace-nowrap overflow-hidden hover:opacity-80 transition-opacity"
                onClick={() => setOpen(value => !value)}
            >
                <Gauge size={11} className="shrink-0 text-gray-500" />
                <BarReading name="CC" row={claude?.find(row => row.active) ?? claude?.find(row => !row.label)} threshold={claudeThreshold} />
                <BarReading name="Codex" row={codex?.find(row => row.active) ?? codex?.[0]} threshold={codexThreshold} />
            </button>
            {open && createPortal(
                <div ref={popover} tabIndex={-1} role="dialog" aria-label="Usage" className="no-drag outline-none fixed right-2 bottom-8 z-50 w-72 max-w-[calc(100vw-16px)]">
                    <UsagePopover claudeThreshold={claudeThreshold} codexThreshold={codexThreshold} onOpenSettings={() => {
                        setOpen(false)
                        onOpenSettings?.()
                    }} />
                </div>,
                document.body
            )}
        </>
    )
}
