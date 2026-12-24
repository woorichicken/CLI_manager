/** macOS's own memory reports: /Library/Logs/DiagnosticReports/JetsamEvent-*.ips — a header line, then the report. */

export const MEMORY_REPORT_FILE = /^JetsamEvent-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2}).*\.ips$/

export interface MemoryReport {
    at: number
    /** own-limit: macOS ended a program that passed the limit set for that one program · mac-short: the whole Mac ran out · unknown: neither can be said. */
    verdict: 'own-limit' | 'mac-short' | 'unknown'
    /** The programs it ended. */
    ended: string[]
}

const OWN_LIMIT = new Set(['per-process-limit', 'highwater'])
const MAC_SHORT = /shortage|thrashing|exhaustion|vm-pageout|swap/

/** The moment in the file's name (this Mac's own time), for a report that cannot be read. */
export function memoryReportTime(file: string): number | null {
    const match = MEMORY_REPORT_FILE.exec(file)
    if (!match) return null
    const [year, month, day, hour, minute, second] = match.slice(1).map(Number)
    return new Date(year, month - 1, day, hour, minute, second).getTime()
}

/** «2026-12-23 20:48:36.31 +0900» */
function reportDate(text: unknown): number | null {
    const match = typeof text === 'string' ? /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.\d+)? ([+-]\d{2})(\d{2})$/.exec(text) : null
    const at = match ? Date.parse(`${match[1]}T${match[2]}${match[3]}:${match[4]}`) : NaN
    return Number.isFinite(at) ? at : null
}

export function readMemoryReport(file: string, text: string | null): MemoryReport | null {
    const named = memoryReportTime(file)
    if (named === null) return null
    const unknown: MemoryReport = { at: named, verdict: 'unknown', ended: [] }
    if (text === null) return unknown
    let report: { date?: unknown; processes?: unknown }
    try {
        report = JSON.parse(text.slice(text.indexOf('\n') + 1))
    } catch {
        return unknown
    }
    const ended = (Array.isArray(report?.processes) ? report.processes : []).filter((p): p is { name?: unknown; reason: string } => typeof p?.reason === 'string')
    const reasons = ended.map((p) => p.reason)
    const verdict = reasons.some((reason) => MAC_SHORT.test(reason)) ? 'mac-short' : reasons.length && reasons.every((reason) => OWN_LIMIT.has(reason)) ? 'own-limit' : 'unknown'
    return { at: reportDate(report.date) ?? named, verdict, ended: [...new Set(ended.map((p) => (typeof p.name === 'string' ? p.name : '')).filter(Boolean))] }
}

export function memoryReportWords({ verdict, ended }: Pick<MemoryReport, 'verdict' | 'ended'>): { title: string; detail: string } {
    const who = ended.length === 0 ? 'a program' : ended.length === 1 ? ended[0] : `${ended.length} programs`
    if (verdict === 'mac-short') return { title: 'macOS ran out of memory', detail: `It ended ${who} to get some back` }
    if (verdict === 'own-limit') return { title: `macOS ended ${who}`, detail: `It passed the memory limit macOS sets for ${ended.length > 1 ? 'each of them' : 'that one program'} — the Mac itself was not out of memory` }
    return { title: ended.length ? `macOS ended ${who}` : 'macOS wrote a memory report', detail: 'The report does not say whether the whole Mac was short' }
}
