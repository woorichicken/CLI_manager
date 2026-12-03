import React, { useState, useEffect, useRef, useCallback } from 'react'
import { Cpu, MemoryStick, HardDrive, Battery, Clock, Terminal, RefreshCw, X, Monitor } from 'lucide-react'
import { SystemInfo } from '../../../shared/types'
import { usePageTabFocus } from '../hooks/usePageTabFocus'
import { StatusPanelSection } from './StatusPanelSection'

/** The meters' column; the queues need more room beside them (T157). */
const WIDTH = 260
const WIDTH_WITH_STATUS = 380

interface SystemMonitorPageProps {
    /** in front of the sessions; behind, the page reads nothing (no system info, no status command) */
    active: boolean
    onClose: () => void
}

/**
 * The System Monitor as a tab (fb-1203 b5891d5d — it was a popover under its header button): CPU, RAM, Disk, Battery,
 * Uptime, the sessions now, and the status command's queues (T157 · T158).
 *
 * Read on demand, as the popover was: when the tab comes to the front and on Refresh — never on a timer, and nothing
 * while it is behind the sessions (the body unmounts then).
 */
export function SystemMonitorPage({ active, onClose }: SystemMonitorPageProps) {
    const root = useRef<HTMLDivElement>(null)
    usePageTabFocus(root, active)
    return (
        <div
            ref={root}
            tabIndex={-1}
            data-system-monitor-page
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden rounded-t bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            {active && <SystemMonitorBody onClose={onClose} />}
        </div>
    )
}

function SystemMonitorBody({ onClose }: { onClose: () => void }) {
    const [info, setInfo] = useState<SystemInfo | null>(null)
    const [loading, setLoading] = useState(true)
    const [statusRefreshKey, setStatusRefreshKey] = useState(0)
    const [hasStatus, setHasStatus] = useState(false)
    const width = hasStatus ? WIDTH_WITH_STATUS : WIDTH
    const handleStatusConfigured = useCallback((configured: boolean) => setHasStatus(configured), [])

    const fetchInfo = async () => {
        setLoading(true)
        try {
            const data = await window.api.getSystemInfo()
            setInfo(data)
        } catch (error) {
            console.error('Failed to get system info:', error)
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        fetchInfo()
    }, [])

    return (
        <>
            <div className="h-8 px-2 gap-1 flex items-center border-b border-white/10 bg-black/30 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0 flex-1 text-xs">
                    <Monitor size={12} className="shrink-0 text-blue-300" />
                    <span className="truncate text-gray-200">System Monitor</span>
                </div>
                <button
                    onClick={() => { fetchInfo(); setStatusRefreshKey(k => k + 1) }}
                    disabled={loading}
                    className="p-1 hover:bg-white/10 rounded transition-colors disabled:opacity-50"
                    title="Refresh"
                >
                    <RefreshCw size={12} className={`text-gray-400 ${loading ? 'animate-spin' : ''}`} />
                </button>
                <button
                    onClick={onClose}
                    className="p-1 hover:bg-white/10 rounded transition-colors"
                    title="Close tab"
                >
                    <X size={12} className="text-gray-400" />
                </button>
            </div>
            <div className="flex-1 min-h-0 overflow-auto p-4">
            <div
                data-system-monitor-panel
                className="mx-auto max-w-full bg-[#1e1e20] border border-white/10 rounded-lg"
                style={{ width }}
            >
            {/* Content */}
            <div className="p-3 space-y-3">
                {loading && !info ? (
                    <div className="flex items-center justify-center py-6">
                        <RefreshCw size={16} className="text-gray-500 animate-spin" />
                        <span className="text-xs text-gray-500 ml-2">Loading...</span>
                    </div>
                ) : info ? (
                    <>
                        {/* CPU */}
                        <MonitorRow
                            testId="cpu"
                            icon={<Cpu size={13} />}
                            label="CPU"
                            value={`${info.cpu.usage.total}%`}
                            percent={info.cpu.usage.total}
                            detail={info.cpu.coreSummary ?? `${info.cpu.count} cores`}
                        >
                            {info.cpu.perCore && info.cpu.perCore.length > 0 && <CoreBars values={info.cpu.perCore} />}
                        </MonitorRow>

                        {/* RAM */}
                        <MonitorRow
                            icon={<MemoryStick size={13} />}
                            label="RAM"
                            value={`${info.memory.usedGB} / ${info.memory.totalGB} GB`}
                            percent={info.memory.usagePercent}
                        />

                        {/* Disk */}
                        <MonitorRow
                            testId="disk"
                            icon={<HardDrive size={13} />}
                            label="Disk"
                            value={`${info.disk.used} / ${info.disk.total}`}
                            percent={parsePercent(info.disk.usagePercent)}
                            detail={`${info.disk.available} free`}
                        />

                        {/* Battery - only show if available */}
                        {info.battery && (
                            <MonitorRow
                                icon={<Battery size={13} />}
                                label="Battery"
                                value={`${info.battery.percent}%`}
                                percent={info.battery.percent}
                                detail={formatBatteryStatus(info.battery)}
                                color={getBatteryColor(info.battery.percent)}
                            />
                        )}

                        {/* Divider */}
                        <div className="border-t border-white/5" />

                        {/* Terminal Info */}
                        <div className="flex items-center gap-2 text-xs" data-system-monitor="sessions">
                            <Terminal size={13} className="text-gray-500 flex-shrink-0" />
                            <span className="text-gray-400">Sessions</span>
                            <span className="text-gray-200 ml-auto font-medium" data-system-monitor-total>{info.terminal.activeSessionCount}</span>
                        </div>
                        {/* Right now: the same working / waiting rule as the sidebar status dots, counted on open */}
                        <div className="flex items-center gap-2 text-xs pl-5" data-system-monitor="activity">
                            <span className="text-gray-500">Now</span>
                            <span className="ml-auto flex items-center gap-2 font-medium">
                                <span
                                    className={info.terminal.workingCount > 0 ? 'text-blue-300' : 'text-gray-500'}
                                    data-system-monitor-working={info.terminal.workingCount}
                                >
                                    {info.terminal.workingCount} working
                                </span>
                                <span className="text-gray-600">·</span>
                                <span
                                    className={info.terminal.waitingCount > 0 ? 'text-amber-300' : 'text-gray-500'}
                                    data-system-monitor-waiting={info.terminal.waitingCount}
                                >
                                    {info.terminal.waitingCount} waiting
                                </span>
                            </span>
                        </div>

                        {/* Uptime */}
                        <div className="flex items-center gap-2 text-xs">
                            <Clock size={13} className="text-gray-500 flex-shrink-0" />
                            <span className="text-gray-400">Uptime</span>
                            <span className="text-gray-200 ml-auto font-medium">{info.uptime.formatted}</span>
                        </div>
                    </>
                ) : (
                    <div className="text-xs text-gray-500 text-center py-4">
                        Failed to load system info
                    </div>
                )}
            </div>

            <StatusPanelSection refreshKey={statusRefreshKey} onConfiguredChange={handleStatusConfigured} />
            </div>
            </div>
        </>
    )
}

// ============================================
// Sub-components
// ============================================

interface MonitorRowProps {
    icon: React.ReactNode
    label: string
    value: string
    percent: number
    detail?: string
    color?: string
    testId?: string
    children?: React.ReactNode
}

/** One thin bar per core, tallest = busiest, so a single pegged core shows even when the total looks calm (fb-1129 2eef9f1a). */
function CoreBars({ values }: { values: number[] }) {
    return (
        <div className="flex items-end gap-0.5 h-5 pl-5" data-system-monitor-cores={values.length} title={values.map((value, index) => `Core ${index + 1}: ${value}%`).join('\n')}>
            {values.map((value, index) => (
                <div key={index} className="flex-1 h-full bg-white/5 rounded-sm flex items-end overflow-hidden" data-system-monitor-core={index}>
                    <div className={`w-full ${getBarColor(value)}`} style={{ height: `${Math.max(Math.min(value, 100), 4)}%` }} data-core-percent={value} />
                </div>
            ))}
        </div>
    )
}

function MonitorRow({ icon, label, value, percent, detail, color, testId, children }: MonitorRowProps) {
    const barColor = color || getBarColor(percent)

    return (
        <div className="space-y-1" data-system-monitor={testId}>
            <div className="flex items-center gap-2 text-xs">
                <span className="text-gray-500 flex-shrink-0">{icon}</span>
                <span className="text-gray-400">{label}</span>
                <span className="text-gray-200 ml-auto font-medium" data-system-monitor-value>{value}</span>
            </div>
            {/* Progress bar */}
            <div className="h-1.5 bg-white/5 rounded-full overflow-hidden">
                <div
                    className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                    style={{ width: `${Math.min(percent, 100)}%` }}
                />
            </div>
            {children}
            {detail && (
                <div className="text-[10px] text-gray-600 pl-5" data-system-monitor-detail>{detail}</div>
            )}
        </div>
    )
}

// ============================================
// Helper functions
// ============================================

function parsePercent(value: string): number {
    const num = parseInt(value.replace('%', ''))
    return isNaN(num) ? 0 : num
}

function getBarColor(percent: number): string {
    if (percent >= 90) return 'bg-red-500'
    if (percent >= 70) return 'bg-yellow-500'
    return 'bg-blue-500'
}

function getBatteryColor(percent: number): string {
    if (percent <= 10) return 'bg-red-500'
    if (percent <= 30) return 'bg-yellow-500'
    return 'bg-green-500'
}

function formatBatteryStatus(battery: NonNullable<SystemInfo['battery']>): string {
    if (battery.status === 'charging') return 'Charging'
    if (battery.status === 'charged') return 'Fully charged'
    if (battery.powerSource === 'AC') return 'On AC power'
    return 'On battery'
}
