import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { rankVisits, type BrowserVisit } from '../../shared/browser'
import { maskSecretLines } from '../maskSecrets'

const FILE_NAME = 'browser-visits.json'
export const BROWSER_VISITS_MAX = 300
const URL_MAX = 2048
const TITLE_MAX = 200
const SAVE_DELAY_MS = 1000
const ONE_TIME_PARAMS = ['access_token', 'id_token', 'samlresponse', 'ticket']

/** The address kept for a visit: http(s), no login, no fragment. Null when it would leave a secret on disk. */
export function visitUrl(raw: string): string | null {
    if (raw.length > URL_MAX) return null
    let url: URL
    try {
        url = new URL(raw)
    } catch {
        return null
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    url.username = ''
    url.password = ''
    url.hash = ''
    const names = new Set([...url.searchParams.keys()].map((name) => name.toLowerCase()))
    if (ONE_TIME_PARAMS.some((name) => names.has(name)) || (names.has('code') && names.has('state'))) return null
    const kept = url.toString()
    let decoded = kept
    try {
        decoded = decodeURIComponent(kept)
    } catch {
        decoded = kept
    }
    return maskSecretLines([kept, decoded], { joinLines: false }).masked > 0 ? null : kept
}

function readVisit(value: unknown): BrowserVisit | null {
    if (!value || typeof value !== 'object') return null
    const { url, title, count, at } = value as Partial<BrowserVisit>
    if (typeof url !== 'string' || visitUrl(url) !== url) return null
    if (typeof title !== 'string' || typeof count !== 'number' || !(count >= 1) || typeof at !== 'number' || !Number.isFinite(at)) return null
    return { url, title: title.slice(0, TITLE_MAX), count: Math.floor(count), at }
}

/** Pages opened in the Browser tab, for the address box's suggestions (c9df3270). This Mac only: one 0600 file, never the API. */
export class BrowserVisits {
    private readonly file: string
    private visits: Map<string, BrowserVisit>
    private timer: ReturnType<typeof setTimeout> | null = null

    constructor(dataDir: string, private readonly now: () => number = Date.now) {
        this.file = join(dataDir, FILE_NAME)
        this.visits = this.read()
    }

    note(rawUrl: string): void {
        const url = visitUrl(rawUrl)
        if (!url) return
        const before = this.visits.get(url)
        this.visits.set(url, { url, title: before?.title ?? '', count: (before?.count ?? 0) + 1, at: this.now() })
        if (this.visits.size > BROWSER_VISITS_MAX) {
            const kept = rankVisits([...this.visits.values()], '', BROWSER_VISITS_MAX, this.now())
            this.visits = new Map(kept.map((visit) => [visit.url, visit]))
        }
        this.saveSoon()
    }

    title(rawUrl: string, title: string): void {
        const visit = this.visits.get(visitUrl(rawUrl) ?? '')
        const shown = maskSecretLines([title.replace(/\s+/g, ' ').trim()], { joinLines: false }).lines[0].slice(0, TITLE_MAX)
        if (!visit || !shown || visit.title === shown) return
        visit.title = shown
        this.saveSoon()
    }

    suggest(query: string, limit: number): BrowserVisit[] {
        return rankVisits([...this.visits.values()], query, limit, this.now())
    }

    clear(): void {
        if (this.timer) clearTimeout(this.timer)
        this.timer = null
        this.visits.clear()
        rmSync(this.file, { force: true })
    }

    flush(): void {
        if (!this.timer) return
        clearTimeout(this.timer)
        this.timer = null
        const next = `${this.file}.tmp`
        try {
            writeFileSync(next, JSON.stringify([...this.visits.values()]), { mode: 0o600 })
            chmodSync(next, 0o600)
            renameSync(next, this.file)
        } catch (error) {
            console.error('[browser-visits] could not save:', error)
        }
    }

    private saveSoon(): void {
        if (this.timer) return
        this.timer = setTimeout(() => this.flush(), SAVE_DELAY_MS)
        this.timer.unref?.()
    }

    private read(): Map<string, BrowserVisit> {
        try {
            const saved: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
            const visits = (Array.isArray(saved) ? saved : []).map(readVisit).filter((visit): visit is BrowserVisit => visit !== null)
            return new Map(visits.slice(0, BROWSER_VISITS_MAX).map((visit) => [visit.url, visit]))
        } catch {
            return new Map()
        }
    }
}
