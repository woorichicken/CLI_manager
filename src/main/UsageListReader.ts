import { currentRows } from '../shared/usageList'
import type { UsageList, UsageListWindow, UsageRow, UsageService } from '../shared/usageList'
import type { UsageSnapshot } from '../shared/types'
import type { PluginCallResult } from '../shared/plugins'
import { appUsageForPhone, shortenEmail, type AgentSwapReader, type AgentSwapUsage, type ReadingWindow } from './phone/phoneUsage'

const MAX_SERVICES = 16
const MAX_ROWS = 32
const MAX_WINDOWS = 8
const BAR_INTERVAL = 5 * 60_000

export interface UsageProvider {
    id: string
    title: string
    read(): Promise<PluginCallResult>
}

function record(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value)
}

function line(value: unknown, max: number): string {
    if (typeof value !== 'string') return ''
    return value.slice(0, max + 256).replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim()
        .replace(/[^\s@<>,;]+@[^\s@<>,;]+/g, email => email.indexOf('@') <= 2 ? '…' + email.slice(email.indexOf('@')) : shortenEmail(email))
        .slice(0, max)
}

function iso(value: unknown): string | undefined {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return
    const calendarDay = new Date(value.slice(0, 10))
    if (!Number.isFinite(calendarDay.getTime()) || calendarDay.toISOString().slice(0, 10) !== value.slice(0, 10)) return
    if (Number.isFinite(Date.parse(value))) return new Date(value).toISOString()
}

function readWindow(value: unknown): UsageListWindow | null {
    if (!record(value)) return null
    const label = line(value.label, 24)
    const { usedPercent } = value
    const resetsAt = value.resetsAt === null ? null : iso(value.resetsAt)
    if (!label || resetsAt === undefined || typeof usedPercent !== 'number' || !Number.isFinite(usedPercent) || usedPercent < 0) return null
    return { label, usedPercent: Math.min(100, usedPercent), resetsAt }
}

function readRow(value: unknown): UsageRow | null {
    if (!record(value) || !Array.isArray(value.windows)) return null
    const windows = value.windows.slice(0, MAX_WINDOWS).map(readWindow).filter((w): w is UsageListWindow => !!w)
    const label = line(value.label, 80)
    const status = line(value.status, 40)
    if (!windows.length && value.windows.length && (!status || status === 'ok')) return null
    const runsOutAt = iso(value.runsOutAt)
    return {
        ...(label && { label }),
        ...(typeof value.active === 'boolean' && { active: value.active }),
        ...(status && { status }),
        windows,
        ...(runsOutAt && { runsOutAt })
    }
}

export function parseUsageList(value: unknown, now = Date.now()): UsageList | null {
    if (!record(value) || !Array.isArray(value.services)) return null
    const readAt = iso(value.readAt)
    if (!readAt) return null
    const services: UsageService[] = []
    let readable = !value.services.length
    for (const item of value.services.slice(0, MAX_SERVICES)) {
        if (!record(item) || !Array.isArray(item.rows)) continue
        const name = line(item.name, 64)
        const agent = item.agent
        if (!name || (agent !== undefined && agent !== 'claude' && agent !== 'codex')) continue
        const rows = item.rows.slice(0, MAX_ROWS).map(readRow).filter((r): r is UsageRow => !!r)
        if (item.rows.length && !rows.length) continue
        readable = true
        const current = currentRows(rows, now)
        if (!current.length || services.some(s => s.name === name || (agent && s.agent === agent))) continue
        services.push({ name, ...(agent && { agent }), rows: current })
    }
    return readable ? { readAt, services } : null
}

export function maskUsageList(list: UsageList, mask: (text: string) => string): UsageList {
    return {
        ...list,
        ...(list.unavailable && { unavailable: mask(list.unavailable) }),
        services: list.services.map(service => ({
            ...service,
            name: mask(service.name),
            rows: service.rows.map(row => ({
                ...row,
                ...(row.label && { label: mask(row.label) }),
                ...(row.status && { status: mask(row.status) }),
                windows: row.windows.map(w => ({ ...w, label: mask(w.label) }))
            }))
        }))
    }
}

function windows(entries: [string, ReadingWindow?][]): UsageListWindow[] {
    return entries.flatMap(([fallback, w]) => {
        if (!w) return []
        const minutes = w.windowMinutes
        const label = !minutes ? fallback : minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`
        return [{ label, usedPercent: w.usedPercent, resetsAt: w.resetsAt }]
    })
}

function fallbackList(snapshot: UsageSnapshot, swap: AgentSwapUsage | null, now: number): UsageList {
    const { claude, codex } = appUsageForPhone(snapshot)
    const accounts = swap?.accounts.map(account => ({
        label: account.label, active: account.active, status: account.status,
        windows: windows([['5h', account.fiveHour], ['7d', account.sevenDay]]),
        runsOutAt: account.sevenDay?.willLastToReset === false ? account.sevenDay.projectedExhaustionAt : undefined
    })) ?? []
    const direct = [
        { name: 'Claude Code', agent: 'claude', rows: accounts },
        { name: 'Codex', agent: 'codex', rows: [{ windows: windows([['5h', swap?.codex?.primary], ['7d', swap?.codex?.secondary]]) }] }
    ]
    const tracker = [
        { name: 'Claude Code', agent: 'claude', rows: [{ windows: windows([['5h', claude?.fiveHour], ['7d', claude?.sevenDay]]) }] },
        { name: 'Codex', agent: 'codex', rows: [{ windows: windows([['7d', codex?.weekly]]) }] }
    ]
    const stamp = swap?.readAt ?? Math.max(claude?.updatedAt ?? 0, codex?.updatedAt ?? 0)
    const readAt = new Date(stamp).toISOString()
    const fromSwap = parseUsageList({ readAt, services: direct }, now)?.services ?? []
    const fromApp = parseUsageList({ readAt, services: tracker }, now)?.services ?? []
    const services: UsageService[] = []
    for (const agent of ['claude', 'codex']) {
        const primary = fromSwap.find(service => service.agent === agent)
        const fallback = fromApp.find(service => service.agent === agent)
        if (primary && fallback && !primary.rows.some(row => row.windows.length)) {
            services.push({ ...primary, rows: [...primary.rows, ...fallback.rows] })
        } else if (primary) services.push(primary)
        else if (fallback) services.push(fallback)
    }
    return { readAt: services.length && stamp ? readAt : null, services }
}

export class UsageListReader {
    private selected: UsageProvider | null = null
    private last: UsageList | null = null
    private displayed: UsageList | null = null
    private pending: Promise<UsageList> | null = null
    private nextRead = 0

    constructor(
        private readonly provider: () => UsageProvider | null,
        private readonly swap: AgentSwapReader,
        private readonly snapshot: () => UsageSnapshot,
        private readonly now: () => number = Date.now,
        private readonly changed?: (list: UsageList) => void
    ) {}

    private select(): UsageProvider | null {
        const provider = this.provider()
        if (this.selected !== provider) {
            this.selected = provider
            this.last = this.displayed = this.pending = null
            this.nextRead = 0
        }
        return provider
    }

    bar(): UsageList {
        return this.select() && this.displayed ? this.displayed : fallbackList(this.snapshot(), null, this.now())
    }

    poll(visible: boolean): number | null {
        const source = this.select()
        if (!source || !visible) return null
        const now = this.now()
        if (now >= this.nextRead) {
            this.nextRead = now + BAR_INTERVAL
            void this.request(source)
        }
        return this.nextRead - now
    }

    async read(): Promise<UsageList> {
        const source = this.select()
        if (!source) {
            const direct = await this.swap.read()
            return this.select() ? this.read() : fallbackList(this.snapshot(), direct, this.now())
        }
        const list = await this.request(source)
        return this.select() === source ? list : this.read()
    }

    private async request(source: UsageProvider): Promise<UsageList> {
        if (this.pending) return this.pending
        const pending = this.readPlugin(source)
        this.pending = pending
        try {
            return await pending
        } finally {
            if (this.pending === pending) this.pending = null
        }
    }

    private async readPlugin(source: UsageProvider): Promise<UsageList> {
        const reply = await source.read().catch(() => null)
        if (this.select() !== source) return this.bar()
        const list = reply?.ok ? parseUsageList(reply.result, this.now()) : null
        if (list) this.last = list
        const shown = list ?? {
            ...(this.last ?? fallbackList(this.snapshot(), await this.swap.read(), this.now())),
            unavailable: line(source.title, 40),
            ...(this.last && { lastGood: true })
        }
        if (this.select() !== source) return this.bar()
        this.displayed = shown
        this.changed?.(shown)
        return shown
    }
}
