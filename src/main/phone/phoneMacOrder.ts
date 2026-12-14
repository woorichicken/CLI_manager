import type { PhoneMac } from '../../shared/phone'
import type { PhoneMacItem, PhoneMacOrderEntry } from '../../shared/types'
import { hostAllowed, isLoopbackHost, type TailscaleMacPeer } from './phoneAccess'

const MAX_MACS = 50
const MAX_NAME_CHARS = 80

function cleanName(raw: unknown, fallbackUrl: string): string {
    const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : ''
    if (text) return text.slice(0, MAX_NAME_CHARS)
    try {
        const parsed = new URL(fallbackUrl)
        if (parsed.hostname.endsWith('.ts.net')) return parsed.hostname.split('.')[0] || parsed.hostname
        return parsed.host
    } catch {
        return fallbackUrl.slice(0, MAX_NAME_CHARS)
    }
}

export function normalizePhoneMacUrl(raw: unknown): string | null {
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim()
    if (!trimmed) return null
    let parsed: URL
    try {
        parsed = new URL(trimmed)
    } catch {
        return null
    }
    if (parsed.username || parsed.password) return null
    if (!hostAllowed(parsed.host)) return null
    const loopback = isLoopbackHost(parsed.host)
    // the phone page's img-src allows *.ts.net only (and loopback): a tailnet IP could never be probed
    if (!loopback && !parsed.hostname.toLowerCase().replace(/\.$/, '').endsWith('.ts.net')) return null
    if (loopback) {
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    } else if (parsed.protocol !== 'https:') {
        return null
    }
    return `${parsed.origin.toLowerCase()}/`
}

export function sanitizeSavedMacOrder(raw: unknown): PhoneMacOrderEntry[] {
    if (!Array.isArray(raw)) return []
    const seen = new Set<string>()
    const result: PhoneMacOrderEntry[] = []
    for (const item of raw) {
        if (result.length >= MAX_MACS) break
        if (!item || typeof item !== 'object') continue
        const entry = item as Record<string, unknown>
        const url = normalizePhoneMacUrl(entry.url)
        if (!url || seen.has(url)) continue
        seen.add(url)
        result.push({
            url,
            name: cleanName(entry.name, url),
            enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true
        })
    }
    return result
}

export function resolvePhoneMacOrder(
    saved: unknown,
    discovered: { self: TailscaleMacPeer | null; peers: TailscaleMacPeer[] }
): PhoneMacItem[] {
    const byUrl = new Map<string, { peer: TailscaleMacPeer; self: boolean }>()
    if (discovered.self) byUrl.set(discovered.self.url, { peer: discovered.self, self: true })
    for (const peer of discovered.peers) {
        if (!byUrl.has(peer.url)) byUrl.set(peer.url, { peer, self: false })
    }

    const cleaned = sanitizeSavedMacOrder(saved)
    const seen = new Set<string>()
    const result: PhoneMacItem[] = []

    for (const entry of cleaned) {
        seen.add(entry.url)
        const live = byUrl.get(entry.url)
        if (live) {
            result.push({
                url: live.peer.url,
                name: live.peer.name,
                enabled: entry.enabled,
                self: live.self,
                fromTailscale: true,
                online: live.peer.online
            })
        } else {
            result.push({
                url: entry.url,
                name: entry.name,
                enabled: entry.enabled,
                self: false,
                fromTailscale: false
            })
        }
    }

    if (discovered.self && !seen.has(discovered.self.url)) {
        seen.add(discovered.self.url)
        result.unshift({
            url: discovered.self.url,
            name: discovered.self.name,
            enabled: true,
            self: true,
            fromTailscale: true,
            online: discovered.self.online
        })
    }

    for (const peer of discovered.peers) {
        if (seen.has(peer.url) || result.length >= MAX_MACS) continue
        seen.add(peer.url)
        result.push({
            url: peer.url,
            name: peer.name,
            enabled: true,
            self: false,
            fromTailscale: true,
            online: peer.online
        })
    }

    return result
}

export function macsForPhoneMe(items: PhoneMacItem[]): PhoneMac[] {
    return items
        .filter((item) => item.enabled)
        .map((item) => ({
            name: item.name,
            url: item.url,
            ...(item.self ? { self: true as const } : {})
        }))
}

export function currentMacDisplayName(discoveredSelf: TailscaleMacPeer | null, fallbackHostname: string): string {
    if (discoveredSelf?.name) return discoveredSelf.name
    const cleaned = fallbackHostname.replace(/\.local$/i, '').replace(/\s+/g, ' ').trim()
    return cleaned ? cleaned.slice(0, MAX_NAME_CHARS) : 'This Mac'
}
