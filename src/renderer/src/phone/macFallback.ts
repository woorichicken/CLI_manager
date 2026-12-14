import type { PhoneMac } from '../../../shared/phone'

export const PHONE_MACS_STORAGE_KEY = 'climanager-phone-macs'
export const OFFLINE_SELF_RETRY_KEY = 'climanager-phone-offline-self-retried'
export const MAC_PROBE_TIMEOUT_MS = 3000

export interface StoredPhoneMacs {
    currentName: string | null
    macs: PhoneMac[]
}

function isLoopbackName(hostname: string): boolean {
    const clean = hostname.toLowerCase().replace(/\.$/, '')
    return clean === 'localhost' || /^127(?:\.\d{1,3}){3}$/.test(clean) || clean === '[::1]' || clean === '::1'
}

export function isAllowedPhoneMacUrl(raw: unknown): string | null {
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
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
    if (!host) return null
    if (isLoopbackName(host)) {
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
        return `${parsed.origin.toLowerCase()}/`
    }
    if (parsed.protocol !== 'https:') return null
    if (host.endsWith('.ts.net')) return `${parsed.origin.toLowerCase()}/`
    return null
}

function cleanStoredMacs(raw: unknown): PhoneMac[] {
    if (!Array.isArray(raw)) return []
    const seen = new Set<string>()
    const result: PhoneMac[] = []
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue
        const entry = item as { name?: unknown; url?: unknown; self?: unknown }
        const url = isAllowedPhoneMacUrl(entry.url)
        if (!url || seen.has(url)) continue
        seen.add(url)
        const name = typeof entry.name === 'string' ? entry.name.replace(/\s+/g, ' ').trim().slice(0, 80) : ''
        result.push({
            name: name || new URL(url).hostname,
            url,
            ...(entry.self === true ? { self: true as const } : {})
        })
    }
    return result
}

export function readStoredPhoneMacs(storage: Pick<Storage, 'getItem'> | null | undefined): StoredPhoneMacs {
    if (!storage) return { currentName: null, macs: [] }
    try {
        const raw = storage.getItem(PHONE_MACS_STORAGE_KEY)
        if (!raw) return { currentName: null, macs: [] }
        const parsed = JSON.parse(raw) as { currentName?: unknown; macs?: unknown } | null
        if (!parsed || typeof parsed !== 'object') return { currentName: null, macs: [] }
        const currentName = typeof parsed.currentName === 'string' && parsed.currentName.trim() ? parsed.currentName.trim().slice(0, 80) : null
        return { currentName, macs: cleanStoredMacs(parsed.macs) }
    } catch {
        return { currentName: null, macs: [] }
    }
}

export function writeStoredPhoneMacs(storage: Pick<Storage, 'setItem'> | null | undefined, currentName: string | null, macs: PhoneMac[]): void {
    if (!storage) return
    try {
        const payload = {
            currentName: currentName && currentName.trim() ? currentName.trim().slice(0, 80) : null,
            macs: cleanStoredMacs(macs)
        }
        storage.setItem(PHONE_MACS_STORAGE_KEY, JSON.stringify(payload))
    } catch {
        // storage unavailable
    }
}

/** The query mark offline.js puts on an automatic move to another Mac, so a page that loaded drops it (a later failure may move again). */
export const FALLBACK_HOP_PARAM = 'hop'

export function clearFallbackHop(): void {
    const url = new URL(window.location.href)
    if (!url.searchParams.has(FALLBACK_HOP_PARAM)) return
    url.searchParams.delete(FALLBACK_HOP_PARAM)
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
}

export function candidateFallbackMacs(macs: PhoneMac[], currentOrigin: string): PhoneMac[] {
    const normalizedCurrent = currentOrigin.toLowerCase()
    const cleaned = cleanStoredMacs(macs)
    return cleaned.filter((mac) => {
        if (mac.self) return false
        try {
            return new URL(mac.url).origin.toLowerCase() !== normalizedCurrent
        } catch {
            return false
        }
    })
}

export function fallbackTargetUrl(macUrl: string, currentSearch: string): string {
    const normalized = isAllowedPhoneMacUrl(macUrl)
    if (!normalized) return ''
    const params = new URLSearchParams(currentSearch)
    const next = new URLSearchParams()
    const session = params.get('session')
    if (session) {
        next.set('session', session)
        const view = params.get('view')
        if (view === 'chat' || view === 'terminal') next.set('view', view)
    }
    return next.toString() ? `${normalized}?${next.toString()}` : normalized
}

export function clearOfflineSelfRetry(storage: Pick<Storage, 'removeItem'> | null | undefined): void {
    if (!storage) return
    try {
        storage.removeItem(OFFLINE_SELF_RETRY_KEY)
    } catch {
        // storage unavailable
    }
}

export async function pickFirstReachableMac(
    candidates: PhoneMac[],
    probe: (mac: PhoneMac) => Promise<boolean>
): Promise<PhoneMac | null> {
    if (candidates.length === 0) return null
    const checks = candidates.map((mac) =>
        probe(mac).catch(() => false)
    )
    for (let i = 0; i < candidates.length; i++) {
        if (await checks[i]) return candidates[i]
    }
    return null
}

export function probeMacImage(macUrl: string, timeoutMs = MAC_PROBE_TIMEOUT_MS): Promise<boolean> {
    const normalized = isAllowedPhoneMacUrl(macUrl)
    if (!normalized) return Promise.resolve(false)
    return new Promise((resolve) => {
        const img = new Image()
        let settled = false
        const finish = (ok: boolean): void => {
            if (settled) return
            settled = true
            window.clearTimeout(timer)
            img.onload = null
            img.onerror = null
            resolve(ok)
        }
        const timer = window.setTimeout(() => {
            img.src = ''
            finish(false)
        }, timeoutMs)
        img.onload = () => finish(img.naturalWidth > 0)
        img.onerror = () => finish(false)
        img.src = `${normalized}phone/icon-192.png?t=${Date.now()}`
    })
}
