import { diskWords, memoryWords, type ResourceEvent, type ResourcesAtView, type ResourceUser } from '../../../../shared/resources'

const USERS_COPIED = 12
const EVENTS_AROUND_MS = 60 * 60_000

export const cpuWords = (percent: number | null): string => (percent === null ? '—' : `${Math.round(percent)}%`)
export const memoryOf = (user: Pick<ResourceUser, 'memoryBytes' | 'memoryKnown'>): string => (user.memoryBytes === null ? '—' : `${user.memoryKnown === 'recent' ? '~' : ''}${memoryWords(user.memoryBytes)}${user.memoryKnown === 'at-least' ? '+' : ''}`)
export const grewWords = (bytes: number | null): string => (bytes === null ? '—' : bytes > 0 ? `+${memoryWords(bytes)}` : memoryWords(bytes))

/** For one that ended before the minute did: its memory at the end is nothing, so its highest says more. */
export const endedWords = (user: Pick<ResourceUser, 'memoryPeakBytes'>): string => `ended in that minute${user.memoryPeakBytes ? `, up to ${memoryWords(user.memoryPeakBytes)}` : ''}`

/** An ISO time with this Mac's own zone, the form `/v1/resources/at` takes. */
export function zonedIso(at: number): string {
    const offset = -new Date(at).getTimezoneOffset()
    const local = new Date(at + offset * 60_000).toISOString().slice(0, 19)
    const pad = (value: number): string => String(Math.floor(Math.abs(value))).padStart(2, '0')
    return `${local}${offset < 0 ? '-' : '+'}${pad(offset / 60)}:${pad(offset % 60)}`
}

/** What the page shows of a moment, as text an agent can go on from. */
export function resourcesForAgent(view: ResourcesAtView, events: ResourceEvent[], otherMac: boolean): string {
    if (view.at === null) return `${view.mac}: nothing was recorded at ${zonedIso(view.asked)}.`
    const at = view.at
    const lines = [`Resources of ${view.mac} at ${zonedIso(at)}`]
    const { totals } = view
    if (totals) {
        const { memory } = totals
        lines.push(`CPU ${Math.round(totals.cpuPercent)}% of all cores · memory ${memoryWords(memory.inUseBytes)} held of ${memoryWords(memory.totalBytes)}, ${memoryWords(memory.movedToDiskBytes)} moved to disk, pressure ${memory.pressure} · ${diskWords(totals.disk.freeBytes)} disk free`)
    }
    lines.push('', `Who used it, largest growth first${view.grewSince ? ` (grew since ${zonedIso(view.grewSince)})` : ''}:`)
    for (const user of view.users.slice(0, USERS_COPIED)) {
        const what = user.processes === 0 ? endedWords(user) : user.kind === 'session' ? `session ${user.key.slice(0, 8)}${user.workspace ? `, ${user.workspace}` : ''}${user.programs ? `: ${user.programs}` : ''}` : `${user.processes} process${user.processes === 1 ? '' : 'es'}`
        lines.push(`- ${user.name} (${what}) — CPU ${cpuWords(user.cpuPercent)}, memory ${memoryOf(user)}, ${grewWords(user.grewBytes)}`)
    }
    const near = events.filter((event) => Math.abs(event.at - at) <= EVENTS_AROUND_MS || Math.abs((event.until ?? event.at) - at) <= EVENTS_AROUND_MS)
    if (near.length) lines.push('', 'Within an hour of it:', ...near.map((event) => `- ${zonedIso(event.at)} ${event.title} — ${event.detail}`))
    const path = `/v1/resources/at?time=${encodeURIComponent(zonedIso(at))}`
    lines.push('', otherMac
        ? `For more from ${view.mac}, use host_api with its Remote hosts name and path ${path}, or GET /v1/hosts/<its name here>/api${path}.`
        : `For more, GET ${path} on the Control API or use the MCP tool get_resources_at.`)
    return lines.join('\n')
}
