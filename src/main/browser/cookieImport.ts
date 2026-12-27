import { execFile } from 'child_process'
import { createDecipheriv, createHash, pbkdf2Sync } from 'crypto'
import { chmodSync, constants, copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'fs'
import { createRequire } from 'module'
import { isIP } from 'net'
import { homedir } from 'os'
import { join } from 'path'
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite'
import { getDomain, parse } from 'tldts'
import type { BrowserLoginProfile } from '../../shared/browser'

export interface ChromiumBrowser {
    id: string
    label: string
    root: string
    keychainService: string
    keychainAccount: string
}

/** Paths under ~/Library/Application Support and Keychain names, as Chromium browsers use them on macOS (Orca's table). */
export const CHROMIUM_BROWSERS: ChromiumBrowser[] = [
    { id: 'chrome', label: 'Google Chrome', root: 'Google/Chrome', keychainService: 'Chrome Safe Storage', keychainAccount: 'Chrome' },
    { id: 'edge', label: 'Microsoft Edge', root: 'Microsoft Edge', keychainService: 'Microsoft Edge Safe Storage', keychainAccount: 'Microsoft Edge' },
    { id: 'brave', label: 'Brave', root: 'BraveSoftware/Brave-Browser', keychainService: 'Brave Safe Storage', keychainAccount: 'Brave' },
    { id: 'arc', label: 'Arc', root: 'Arc/User Data', keychainService: 'Arc Safe Storage', keychainAccount: 'Arc' },
    { id: 'chromium', label: 'Chromium', root: 'Chromium', keychainService: 'Chromium Safe Storage', keychainAccount: 'Chromium' }
]

export interface CookieSource {
    id: string
    label: string
    cookiesPath: string
    browser: ChromiumBrowser
    profileLabel: string
    activeTime: number
    activeOrder: number
}

export interface ImportedCookie {
    url: string
    name: string
    value: string
    domain?: string
    path: string
    secure: boolean
    httpOnly: boolean
    expirationDate?: number
    sameSite: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
}

export interface CookieReadResult {
    cookies: ImportedCookie[]
    skippedGoogle: number
    undecryptable: number
}

const WINDOWS_EPOCH_OFFSET_SECONDS = 11_644_473_600
const HOST_HASH_BYTES = 32
const HOST_HASH_SCHEMA = 24
const KEYCHAIN_TIMEOUT_MS = 60_000
const SNAPSHOT_ATTEMPTS = 3
const SNAPSHOT_PREFIX = 'browser-cookie-snapshots-'
const SNAPSHOT_DIR = /^browser-cookie-snapshots-([1-9]\d*)-[a-zA-Z0-9]{6}(?:-discarded)?$/
const SAME_SITE: Record<number, ImportedCookie['sameSite']> = { 0: 'no_restriction', 1: 'lax', 2: 'strict' }
const CHALLENGE_COOKIE = /^(?:__cf_bm|cf_clearance|_cfuvid)$/i
const CSRF_COOKIE = /^[cx]srf(?:[-_]?token)?$/i

export function defaultBrowserRoot(): string {
    return join(homedir(), 'Library', 'Application Support')
}

export class CookieSnapshotChangedError extends Error {
    constructor() {
        super('The browser is saving cookies. Try again in a moment.')
    }
}

export function createCookieSnapshotDirectory(dataDir: string): string {
    return mkdtempSync(join(dataDir, `${SNAPSHOT_PREFIX}${process.pid}-`))
}

export function removeCookieSnapshotDirectory(directory: string): void {
    const discarded = `${directory}-discarded`
    try {
        renameSync(directory, discarded)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    rmSync(discarded, { recursive: true, force: true })
}

export function cleanStaleCookieSnapshots(dataDir: string): void {
    for (const directory of readdirSync(dataDir, { withFileTypes: true })) {
        if (!directory.isDirectory()) continue
        const owner = SNAPSHOT_DIR.exec(directory.name)?.[1]
        if (!owner) continue
        try {
            process.kill(Number(owner), 0)
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
                rmSync(join(dataDir, directory.name), { recursive: true, force: true })
            }
        }
    }
}

/** Every profile of every Chromium browser found under `root` that has a cookie file. */
export function listCookieSources(root: string, browserId?: string): CookieSource[] {
    const sources: CookieSource[] = []
    for (const browser of CHROMIUM_BROWSERS) {
        if (browserId && browser.id !== browserId) continue
        const base = join(root, browser.root)
        if (!existsSync(base)) continue
        const state = profileState(base)
        let profiles: string[]
        try {
            profiles = readdirSync(base).filter((entry) => entry === 'Default' || /^Profile \d+$/.test(entry)).sort()
        } catch {
            continue
        }
        for (const profile of profiles) {
            const cookiesPath = [join(base, profile, 'Network', 'Cookies'), join(base, profile, 'Cookies')].find((path) => existsSync(path))
            if (!cookiesPath) continue
            const info = state?.info_cache?.[profile]
            const profileLabel = typeof info?.name === 'string' && info.name.trim() ? info.name.trim().slice(0, 80) : profile
            const order = Array.isArray(state?.last_active_profiles) ? state.last_active_profiles.indexOf(profile) : -1
            sources.push({
                id: `${browser.id}:${profile}`,
                label: `${browser.label} — ${profileLabel}`,
                cookiesPath,
                browser,
                profileLabel,
                activeTime: Number(info?.active_time) || 0,
                activeOrder: order < 0 ? Number.MAX_SAFE_INTEGER : order
            })
        }
    }
    return sources
}

interface ChromeProfileState {
    info_cache?: Record<string, { name?: unknown; active_time?: unknown }>
    last_active_profiles?: unknown
}

function profileState(base: string): ChromeProfileState | undefined {
    try {
        return (JSON.parse(readFileSync(join(base, 'Local State'), 'utf-8')) as { profile?: ChromeProfileState }).profile
    } catch {
        return undefined
    }
}

/** `security` waits on the Keychain prompt; the person may take a while or say no. */
export function readKeychainPassword(service: string, account: string): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile('/usr/bin/security', ['find-generic-password', '-w', '-s', service, '-a', account], { timeout: KEYCHAIN_TIMEOUT_MS }, (error, stdout) => {
            if (error) reject(new Error('The Keychain did not give the key (denied, timed out, or the browser is not set up).'))
            else resolve(stdout.trim())
        })
    })
}

const DOMAIN_OPTIONS = { allowPrivateDomains: true, extractHostname: false }

export function defaultLoginDomain(hostname: string): string {
    const host = hostname.replace(/\.$/, '')
    if (!host.startsWith('www.')) return host
    return parse(host, DOMAIN_OPTIONS).subdomain ? host.slice(4) : host
}

export function cleanDomains(raw: string[], onPublicSuffix?: (host: string) => void): string[] {
    const domains = new Set<string>()
    for (const entry of raw) {
        let host = entry.trim().toLowerCase()
        if (!host) continue
        try {
            if (/^[a-z]+:\/\//.test(host)) host = new URL(host).hostname
        } catch {
            continue
        }
        host = defaultLoginDomain(host.replace(/^\.+/, '').replace(/\/.*$/, '').replace(/:\d+$/, ''))
        if (!/^[a-z0-9.-]+$/.test(host) || host.includes('..') || host.endsWith('.')) continue
        const { domain, isIcann, isPrivate } = parse(host, DOMAIN_OPTIONS)
        if (domain || isIP(host) || host === 'localhost') domains.add(host)
        else if (isIcann || isPrivate) onPublicSuffix?.(host)
    }
    return [...domains]
}

function hostMatches(hostKey: string, domains: string[]): boolean {
    const host = hostKey.replace(/^\./, '').toLowerCase()
    return domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
}

/** Google's sign-in cookies are bound to the device: Google refuses them in another browser (Orca skips them too). */
export function isGoogleHost(hostKey: string): boolean {
    const host = hostKey.replace(/^\./, '').replace(/\.$/, '').toLowerCase()
    return host === 'google.com' || host.endsWith('.google.com')
}

export function decryptCookieValue(encrypted: Uint8Array, password: string, hostKey: string, schema: number): string | null {
    const bytes = Buffer.from(encrypted)
    const version = bytes.subarray(0, 3).toString('utf-8')
    if (version !== 'v10' && version !== 'v11') return null
    try {
        const key = pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1')
        const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
        let plain = Buffer.concat([decipher.update(bytes.subarray(3)), decipher.final()])
        const hostHash = createHash('sha256').update(hostKey).digest()
        if (schema >= HOST_HASH_SCHEMA) {
            if (!plain.subarray(0, HOST_HASH_BYTES).equals(hostHash)) return null
            plain = plain.subarray(HOST_HASH_BYTES)
        }
        return plain.toString('utf-8')
    } catch {
        return null
    }
}

let sqlite: { DatabaseSync: typeof DatabaseSyncType } | null = null

interface CookieMetadata {
    rowid: bigint
    host_key: string
    name: string
    path: string
    expires_utc: bigint
    is_secure: bigint
    is_httponly: bigint
    samesite: bigint
    top_frame_site_key: string | null
    is_persistent: bigint | null
}

function cookieDatabase(cookiesPath: string): DatabaseSyncType {
    sqlite ??= createRequire(__filename)('node:sqlite') as { DatabaseSync: typeof DatabaseSyncType }
    return new sqlite.DatabaseSync(cookiesPath, { readOnly: true })
}

function metadata(db: DatabaseSyncType): CookieMetadata[] {
    const columns = new Set(db.prepare('PRAGMA table_info(cookies)').all().map((column) => column.name))
    const partition = columns.has('top_frame_site_key') ? 'top_frame_site_key' : 'NULL AS top_frame_site_key'
    const persistence = columns.has('is_persistent') ? 'is_persistent' : 'NULL AS is_persistent'
    const select = db.prepare(
        `SELECT rowid, host_key, name, path, expires_utc, is_secure, is_httponly, samesite, ${partition}, ${persistence} FROM cookies`
    )
    select.setReadBigInts(true)
    return select.all() as unknown as CookieMetadata[]
}

function registrableDomain(host: string): string | null {
    return getDomain(host, DOMAIN_OPTIONS)
}

function expirationOf(row: CookieMetadata): number | undefined {
    if (row.is_persistent === 0n || row.expires_utc <= 0n) return undefined
    return Number(row.expires_utc / 1000n) / 1000 - WINDOWS_EPOCH_OFFSET_SECONDS
}

function eligibleCookie(row: CookieMetadata, now: number): boolean {
    if (row.top_frame_site_key || CHALLENGE_COOKIE.test(row.name)) return false
    if (row.host_key.startsWith('.') && !registrableDomain(row.host_key.slice(1))) return false
    const expires = expirationOf(row)
    if (expires !== undefined && expires <= now / 1000) return false
    const secure = row.is_secure === 1n
    const name = row.name.toLowerCase()
    if (!secure && (row.samesite === 0n || /^__(?:host|secure|http)-/.test(name))) return false
    if (name.startsWith('__host-') && (row.host_key.startsWith('.') || row.path !== '/')) return false
    if ((name.startsWith('__http-') || name.startsWith('__host-http-')) && row.is_httponly !== 1n) return false
    return true
}

function looksLikeLoginCookie(cookie: { httpOnly: boolean; name: string }): boolean {
    return cookie.httpOnly && Boolean(cookie.name) && !CSRF_COOKIE.test(cookie.name)
}

function requestCookieHosts(url: URL): string[] {
    const host = url.hostname.toLowerCase()
    const base = registrableDomain(host)
    const hosts = [host]
    if (!base) return hosts
    const labels = host.split('.')
    for (let i = 0; i <= labels.length - base.split('.').length; i++) {
        hosts.push('.' + labels.slice(i).join('.'))
    }
    return hosts
}

function matchesRequest(row: CookieMetadata, url: URL, hosts: readonly string[]): boolean {
    if (!hosts.includes(row.host_key.toLowerCase())) return false
    if (row.is_secure === 1n && url.protocol !== 'https:') return false
    const path = row.path || '/'
    return url.pathname === path || url.pathname.startsWith(path.endsWith('/') ? path : `${path}/`)
}

function fileRevision(cookiesPath: string): { revision: string; hasWal: boolean } {
    const files = ['', '-wal'].map((suffix) => statSync(cookiesPath + suffix, { bigint: true, throwIfNoEntry: false }))
    const revision = files.map((file) => file ? `${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}` : '-').join('/')
    return { revision, hasWal: files[1] !== undefined }
}

function withCookieSnapshot<T>(cookiesPath: string, snapshotDirectory: string, read: (snapshot: string) => T): { revision: string; result: T } {
    for (let attempt = 0; attempt < SNAPSHOT_ATTEMPTS; attempt++) {
        const before = fileRevision(cookiesPath)
        const directory = mkdtempSync(join(snapshotDirectory, 'read-'))
        const snapshot = join(directory, 'Cookies')
        try {
            try {
                const suffixes = before.hasWal ? ['', '-wal'] : ['']
                for (const suffix of suffixes) {
                    copyFileSync(cookiesPath + suffix, snapshot + suffix, constants.COPYFILE_FICLONE)
                    chmodSync(snapshot + suffix, 0o600)
                }
            } catch (error) {
                if (fileRevision(cookiesPath).revision !== before.revision) continue
                throw error
            }
            if (fileRevision(cookiesPath).revision !== before.revision) continue
            return { revision: before.revision, result: read(snapshot) }
        } finally {
            rmSync(directory, { recursive: true, force: true })
        }
    }
    throw new CookieSnapshotChangedError()
}

export type ChromeMetadataCache = Map<string, { revision: string; byHost: Map<string, CookieMetadata[]> }>

function cachedMetadata(cookiesPath: string, cache: ChromeMetadataCache, snapshotDirectory: string): Map<string, CookieMetadata[]> {
    const cached = cache.get(cookiesPath)
    if (cached?.revision === fileRevision(cookiesPath).revision) return cached.byHost
    const byHost = new Map<string, CookieMetadata[]>()
    const { revision, result: cookies } = withCookieSnapshot(cookiesPath, snapshotDirectory, (snapshot) => {
        const db = cookieDatabase(snapshot)
        try {
            return metadata(db)
        } finally {
            db.close()
        }
    })
    for (const row of cookies) {
        const host = row.host_key.toLowerCase()
        const rows = byHost.get(host)
        if (rows) rows.push(row)
        else byHost.set(host, [row])
    }
    cache.set(cookiesPath, { revision, byHost })
    return byHost
}

export function findChromeLoginProfiles(root: string, url: URL, cache: ChromeMetadataCache, snapshotDirectory: string, now = Date.now()): BrowserLoginProfile[] {
    if (isGoogleHost(url.hostname)) return []
    const sources = listCookieSources(root, 'chrome')
        .sort((a, b) => b.activeTime - a.activeTime || a.activeOrder - b.activeOrder || a.id.localeCompare(b.id))
    const files = new Set(sources.map((source) => source.cookiesPath))
    for (const file of cache.keys()) if (!files.has(file)) cache.delete(file)
    const hosts = requestCookieHosts(url)
    return sources.flatMap((source) => {
        try {
            const index = cachedMetadata(source.cookiesPath, cache, snapshotDirectory)
            const matches = hosts.flatMap((host) => index.get(host) ?? [])
                .filter((row) => eligibleCookie(row, now) && matchesRequest(row, url, hosts))
            if (!matches.some((row) => looksLikeLoginCookie({ httpOnly: row.is_httponly === 1n, name: row.name }))) return []
            const sharedDomains = [...new Set(matches.filter((row) => row.host_key.startsWith('.')).map((row) => row.host_key.slice(1)))].sort()
            return [{ id: source.id, label: source.profileLabel, sharedDomains }]
        } catch {
            cache.delete(source.cookiesPath)
            return []
        }
    })
}

export function hasLoginCookie(cookies: ImportedCookie[]): boolean {
    return cookies.some(looksLikeLoginCookie)
}

export function readChromiumCookies(cookiesPath: string, password: string, target: string[] | URL, snapshotDirectory: string, now = Date.now()): CookieReadResult {
    const request = target instanceof URL ? target : null
    const hosts = request ? requestCookieHosts(request) : []
    const result: CookieReadResult = { cookies: [], skippedGoogle: 0, undecryptable: 0 }
    if (request && isGoogleHost(request.hostname)) return result
    const selected: { row: CookieMetadata; value: string; encrypted: Uint8Array | undefined }[] = []
    const { result: schema } = withCookieSnapshot(cookiesPath, snapshotDirectory, (snapshot) => {
        const db = cookieDatabase(snapshot)
        try {
            const meta = db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value?: string } | undefined
            const values = db.prepare('SELECT value, encrypted_value FROM cookies WHERE rowid = ?')
            for (const row of metadata(db)) {
                if (Array.isArray(target) ? !hostMatches(row.host_key, target) : !matchesRequest(row, target, hosts)) continue
                if (isGoogleHost(row.host_key)) {
                    result.skippedGoogle++
                    continue
                }
                if (!eligibleCookie(row, now)) continue
                const data = values.get(row.rowid)
                if (typeof data?.value !== 'string') {
                    result.undecryptable++
                    continue
                }
                const encrypted = data.encrypted_value instanceof Uint8Array ? data.encrypted_value : undefined
                selected.push({ row, value: data.value, encrypted })
            }
            return Number(meta?.value ?? 0)
        } finally {
            db.close()
        }
    })
    for (const { row, value: plaintext, encrypted } of selected) {
        const value = plaintext || (encrypted?.length ? decryptCookieValue(encrypted, password, row.host_key, schema) : '')
        if (value === null) {
            result.undecryptable++
            continue
        }
        const host = row.host_key.replace(/^\./, '')
        const secure = row.is_secure === 1n
        result.cookies.push({
            url: request ? request.origin + request.pathname : `${secure ? 'https' : 'http'}://${host}`,
            name: row.name,
            value,
            domain: row.host_key.startsWith('.') ? row.host_key : undefined,
            path: row.path || '/',
            secure,
            httpOnly: row.is_httponly === 1n,
            expirationDate: expirationOf(row),
            sameSite: SAME_SITE[Number(row.samesite)] ?? 'unspecified'
        })
    }
    return result
}
