import { useCallback, useEffect, useState } from 'react'
import { Gauge, RefreshCw, X } from 'lucide-react'
import { PHONE_API } from '../../../shared/phone'
import type { UsageList, UsageListWindow } from '../../../shared/usageList'
import { getJson } from './api'
import { accountStatus, EMPTY_USAGE, readTime, resetText, runsOut, unavailableNote, visibleUsage } from './usageText'
import './phone-dock.css'

const WARN_PERCENT = 80

function Bar({ limit, testId }: { limit: UsageListWindow; testId: string }) {
    const used = Math.round(limit.usedPercent)
    const reset = resetText(limit.resetsAt)
    return (
        <div className="phone-usage-bar" data-testid={testId} data-used={used}>
            <span className="phone-usage-bar-label">{limit.label}</span>
            <span className="phone-usage-track" aria-hidden="true">
                <span className={`phone-usage-fill${used >= WARN_PERCENT ? ' is-warn' : ''}`} style={{ width: `${used}%` }} />
            </span>
            <span className="phone-usage-pct">{used}%</span>
            {reset && <span className="phone-usage-reset">{reset}</span>}
        </div>
    )
}

export function PhoneUsagePanel({ onClose }: { onClose: () => void }) {
    const [reply, setData] = useState<UsageList | null>(null)
    const [failed, setFailed] = useState(false)
    const [loading, setLoading] = useState(false)

    const load = useCallback(() => {
        setLoading(true)
        setFailed(false)
        getJson<UsageList>(PHONE_API.usage)
            .then((body) => setData(body))
            .catch(() => setFailed(true))
            .finally(() => setLoading(false))
    }, [])
    useEffect(() => load(), [load])
    const [, setTick] = useState(0)
    useEffect(() => {
        const timer = setInterval(() => setTick((tick) => tick + 1), 60_000)
        return () => clearInterval(timer)
    }, [])

    const data = visibleUsage(reply)
    return (
        <section className="phone-dock-panel phone-usage-panel" data-testid="phone-usage-panel" aria-label="Usage">
            <header className="phone-dock-head">
                <Gauge size={16} aria-hidden="true" />
                <span className="phone-dock-title">Usage</span>
                <span className="phone-dock-order">{loading ? 'Reading…' : readTime(data)}</span>
                <button type="button" className="phone-icon-button" aria-label="Read again" data-testid="phone-usage-refresh" onClick={load} disabled={loading}>
                    <RefreshCw size={16} />
                </button>
                <button type="button" className="phone-icon-button" aria-label="Close usage" data-testid="phone-usage-close" onClick={onClose}>
                    <X size={18} />
                </button>
            </header>
            {failed && <div className="phone-dock-status">Couldn't read usage from the Mac.</div>}
            {data?.unavailable && <div className="phone-dock-status">{unavailableNote(data)}</div>}
            <div className="phone-dock-list">
                {data === null && !failed && <p className="phone-usage-note">Reading…</p>}
                {data?.services.length === 0 && <p className="phone-usage-note">{EMPTY_USAGE}</p>}
                {data?.services.map((service, index) => (
                    <div className="phone-usage-group" key={index} data-testid={`phone-usage-${service.agent ?? 'service'}`}>
                        <div className="phone-dock-section-title">{service.name}</div>
                        {service.rows.map((row, i) => {
                            const warning = runsOut(row.runsOutAt)
                            const status = accountStatus(row.status)
                            const prefix = row.label ? 'account' : service.agent ?? 'service'
                            return (
                                <div key={i} className={row.label ? 'phone-usage-account' : undefined} data-testid={row.label ? 'phone-usage-account' : undefined} data-active={row.active || undefined}>
                                    {(row.label || status) && (
                                        <div className="phone-usage-account-head">
                                            {row.label && <span className="phone-usage-account-label">{row.label}</span>}
                                            {row.active && <span className="phone-usage-badge">active</span>}
                                            {status && <span className="phone-usage-badge is-dim">{status}</span>}
                                        </div>
                                    )}
                                    {row.windows.map((limit, j) => <Bar key={j} limit={limit} testId={`phone-usage-${prefix}-${limit.label}`} />)}
                                    {warning && <p className="phone-usage-warn" data-testid="phone-usage-runs-out">{warning}</p>}
                                </div>
                            )
                        })}
                    </div>
                ))}
            </div>
        </section>
    )
}
