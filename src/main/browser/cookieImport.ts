import { execFile } from 'child_process'
import { createDecipheriv, createHash, pbkdf2Sync } from 'crypto'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs'
import { createRequire } from 'module'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite'

/**
 * Logins from a Chromium browser on this Mac (decision 0025, after Orca and Paradev): its cookie file, decrypted with the
 * key macOS keeps in the Keychain («Chrome Safe Storage» — macOS asks the person first). Copied once, only for the
 * domains the person names; never kept in sync. Google sign-in cookies are bound to the device and Google refuses them
 * elsewhere, so they are skipped.
 */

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
const SAME_SITE: Record<number, ImportedCookie['sameSite']> = { 0: 'no_restriction', 1: 'lax', 2: 'strict' }

export function defaultBrowserRoot(): string {
    return join(homedir(), 'Library', 'Application Support')
}

/** Every profile of every Chromium browser found under `root` that has a cookie file. */
export function listCookieSources(root: string): CookieSource[] {
    const sources: CookieSource[] = []
    for (const browser of CHROMIUM_BROWSERS) {
        const base = join(root, browser.root)
        if (!existsSync(base)) continue
        const names = profileNames(base)
        let profiles: string[]
        try {
            profiles = readdirSync(base).filter((entry) => entry === 'Default' || /^Profile \d+$/.test(entry)).sort()
        } catch {
            continue
        }
        for (const profile of profiles) {
            const cookiesPath = [join(base, profile, 'Network', 'Cookies'), join(base, profile, 'Cookies')].find((path) => existsSync(path))
            if (!cookiesPath) continue
            sources.push({ id: `${browser.id}:${profile}`, label: `${browser.label} — ${names[profile] ?? profile}`, cookiesPath, browser })
        }
    }
    return sources
}

function profileNames(base: string): Record<string, string> {
    try {
        const state = JSON.parse(readFileSync(join(base, 'Local State'), 'utf-8')) as { profile?: { info_cache?: Record<string, { name?: unknown }> } }
        const cache = state.profile?.info_cache ?? {}
        return Object.fromEntries(Object.entries(cache).flatMap(([dir, info]) => (typeof info.name === 'string' ? [[dir, info.name]] : [])))
    } catch {
        return {}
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

/** Domains as the person typed them: hosts, lower case, without a leading «www.» or dot. */
export function cleanDomains(raw: string[]): string[] {
    const domains = new Set<string>()
    for (const entry of raw) {
        let host = entry.trim().toLowerCase()
        if (!host) continue
        try {
            if (/^[a-z]+:\/\//.test(host)) host = new URL(host).hostname
        } catch {
            continue
        }
        host = host.replace(/^\.+/, '').replace(/^www\./, '').replace(/\/.*$/, '').replace(/:\d+$/, '')
        if (/^[a-z0-9.-]+$/.test(host) && host.includes('.')) domains.add(host)
        else if (host === 'localhost') domains.add(host)
    }
    return [...domains]
}

function hostMatches(hostKey: string, domains: string[]): boolean {
    const host = hostKey.replace(/^\./, '').toLowerCase()
    return domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
}

function isGoogleHost(hostKey: string): boolean {
    const host = hostKey.replace(/^\./, '').toLowerCase()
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
        if (schema >= HOST_HASH_SCHEMA && plain.length >= HOST_HASH_BYTES && plain.subarray(0, HOST_HASH_BYTES).equals(hostHash)) {
            plain = plain.subarray(HOST_HASH_BYTES)
        }
        return plain.toString('utf-8')
    } catch {
        return null
    }
}

let sqlite: { DatabaseSync: typeof DatabaseSyncType } | null = null

interface CookieRow {
    host_key: string
    name: string
    value: string
    encrypted_value: Uint8Array
    path: string
    expires_utc: number | bigint
    is_secure: number
    is_httponly: number
    samesite: number
}

/** Reads a copy (the browser keeps the file locked while it runs). */
export function readChromiumCookies(cookiesPath: string, password: string, domains: string[], now = Date.now()): CookieReadResult {
    sqlite ??= createRequire(__filename)('node:sqlite') as { DatabaseSync: typeof DatabaseSyncType }
    const dir = mkdtempSync(join(tmpdir(), 'climanager-cookies-'))
    const copy = join(dir, 'Cookies')
    try {
        copyFileSync(cookiesPath, copy)
        if (existsSync(`${cookiesPath}-wal`)) copyFileSync(`${cookiesPath}-wal`, `${copy}-wal`)
        const db = new sqlite.DatabaseSync(copy, { readOnly: true })
        try {
            const meta = db.prepare(`SELECT value FROM meta WHERE key = 'version'`).get() as { value?: string } | undefined
            const schema = Number(meta?.value ?? 0)
            const select = db.prepare('SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite FROM cookies')
            // Chrome's expiry (µs since 1601, ~1.3e16) is past 2^53: node:sqlite refuses it as a number
            select.setReadBigInts(true)
            const rows = select.all() as unknown as CookieRow[]
            const result: CookieReadResult = { cookies: [], skippedGoogle: 0, undecryptable: 0 }
            const nowSeconds = now / 1000
            for (const row of rows) {
                if (!hostMatches(row.host_key, domains)) continue
                if (isGoogleHost(row.host_key)) {
                    result.skippedGoogle++
                    continue
                }
                const value = row.value || (row.encrypted_value?.length ? decryptCookieValue(row.encrypted_value, password, row.host_key, schema) : '')
                if (value === null) {
                    result.undecryptable++
                    continue
                }
                const expiresMicro = BigInt(row.expires_utc)
                const expirationDate = expiresMicro > 0n ? Number(expiresMicro / 1000n) / 1000 - WINDOWS_EPOCH_OFFSET_SECONDS : undefined
                if (expirationDate !== undefined && expirationDate < nowSeconds) continue
                const host = row.host_key.replace(/^\./, '')
                const secure = Number(row.is_secure) === 1
                const sameSite = SAME_SITE[Number(row.samesite)] ?? 'unspecified'
                result.cookies.push({
                    url: `${secure ? 'https' : 'http'}://${host}${row.path || '/'}`,
                    name: row.name,
                    value,
                    domain: row.host_key.startsWith('.') ? row.host_key : undefined,
                    path: row.path || '/',
                    secure,
                    httpOnly: Number(row.is_httponly) === 1,
                    expirationDate,
                    sameSite: sameSite === 'no_restriction' && !secure ? 'unspecified' : sameSite
                })
            }
            return result
        } finally {
            db.close()
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}
