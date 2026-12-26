import { currentRows, type UsageList } from '../../../shared/usageList'
import { formatAgo } from '../utils/board'

export const EMPTY_USAGE = 'No usage yet — it shows after Claude Code or Codex runs on the Mac.'

export function accountStatus(status?: string): string | null {
    return status && status !== 'ok' ? status.replace(/_/g, ' ') : null
}

export function visibleUsage(list: UsageList | null, view: 'list' | 'bar' = 'list'): UsageList | null {
    if (!list || (view === 'list' && list.lastGood)) return list
    const now = Date.now()
    const services = list.services
        .map(service => ({ ...service, rows: currentRows(service.rows, now) }))
        .filter(service => service.rows.length > 0)
    return { ...list, services }
}

export function readTime(data: UsageList | null): string {
    if (!data?.readAt || (!data.services.length && !data.lastGood)) return ''
    const age = formatAgo(Date.parse(data.readAt), Date.now())
    return `${data.unavailable ? 'as of' : 'read'} ${age === 'now' ? 'now' : age + ' ago'}`
}

export function unavailableNote(data: UsageList): string {
    return `${data.unavailable} didn't answer.${data.lastGood ? ' These are its last numbers.' : ''}`
}

export function runsOut(at?: string): string | null {
    const remaining = untilReset(at ?? null)
    return remaining && remaining !== 'resetting' ? `Runs out ${remaining} at this pace` : null
}

export function resetText(iso: string | null): string | null {
    const remaining = untilReset(iso)
    return remaining && remaining !== 'resetting' ? `resets ${remaining}` : remaining
}
export function untilReset(iso: string | null, now = Date.now()): string | null {
    if (!iso) return null
    const ms = Date.parse(iso) - now
    if (!Number.isFinite(ms)) return null
    if (ms <= 0) return 'resetting'
    const minutes = Math.round(ms / 60_000)
    const days = Math.floor(minutes / 1440)
    const hours = Math.floor((minutes % 1440) / 60)
    const rest = minutes % 60
    if (days > 0) return `in ${days}d ${hours}h`
    if (hours > 0) return `in ${hours}h ${rest}m`
    return `in ${rest}m`
}
