export interface UsageListWindow {
    label: string
    usedPercent: number
    resetsAt: string | null
}

export interface UsageRow {
    label?: string
    active?: boolean
    status?: string
    windows: UsageListWindow[]
    runsOutAt?: string
}

export interface UsageService {
    name: string
    agent?: 'claude' | 'codex'
    rows: UsageRow[]
}

export interface UsageList {
    readAt: string | null
    services: UsageService[]
    unavailable?: string
    lastGood?: boolean
}

export function currentRows(rows: UsageRow[], now: number): UsageRow[] {
    return rows.map(row => ({
        ...row,
        windows: row.windows.filter(w => w.resetsAt === null || Date.parse(w.resetsAt) > now)
    })).filter(row => row.windows.length || (row.status && row.status !== 'ok'))
}
