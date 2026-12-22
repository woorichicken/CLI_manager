import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { rankVisits, type BrowserVisit } from '../../shared/browser'
import { maskSecretLines } from '../maskSecrets'

const FILE_NAME = 'browser-visits.json'
export const BROWSER_VISITS_MAX = 300
const URL_MAX = 2048
const TITLE_MAX = 200
const SAVE_DELAY_MS = 1000
const SECRET_PARAM = /token|secret|passw|passcode|pwd|signature|session|sess_?id|credential|jwt|saml|assertion|ticket|magic|invit|verif|nonce/i
const SECRET_PARAM_WORDS = new Set(['code', 'otp', 'pw', 'pass', 'pin', 'sig', 'sid', 'key', 'auth', 'hash', 'hmac'])
const SIGN_IN_STEP = /reset|invit|verif|confirm|activat|magic|unsubscribe|oauth|callback|saml|signin|sign[-_]in|login|password|passcode|recover|^(?:log[-_]in|sso|otp|cb|auth|token|join|accept)$/i
const RANDOM_VALUE = /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9_+/=.-]{20,}$/
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const DECODE_ROUNDS = 3
const NESTED_URL_DEPTH = 3
const NESTED_BASE = 'http://nested.invalid/'

const SIGN_IN_TITLE = /인증|확인|코드|로그인|비밀번호|일회용|보안|code|verif|confirm|password|otp|2fa|one-time|security|authenticat|step|log[- ]?in|sign[- ]?in|\bpin\b/i
const CODE_IN_TITLE = /(?<![A-Za-z0-9])(?=[A-Za-z-]*\d)[A-Za-z0-9-]{4,}|\d(?:[ .-]?\d){3,7}/
const ONLY_A_CODE = /^\d(?:[ -]?\d){3,7}$/
const DATES = [
    /(?<!\d)(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?!\d)/g,
    /(?<!\d)(?:19|20)\d{2}([-./])(?:0?[1-9]|1[0-2])(?:\1(?:0?[1-9]|[12]\d|3[01]))?(?!\d)/g,
    /(?<!\d)\d{1,2}([-./])\d{1,2}\1(?:19|20)\d{2}(?!\d)/g,
    /(?<!\d)(?:19|20)\d{2} ?[-~\u2010-\u2015] ?(?:19|20)\d{2}(?!\d)/g
]
const LONE_NUMBER = /(?<![A-Za-z0-9])\d(?:[ \u2010-\u2015-]?\d)*(?![A-Za-z0-9])/g
const LONE_CODE_DIGITS = 6
const LONE_ID_DIGITS = 9

function decoded(text: string): string {
    let current = text
    for (let round = 0; round < DECODE_ROUNDS; round++) {
        try {
            const next = decodeURIComponent(current)
            if (next === current) return current
            current = next
        } catch {
            return current
        }
    }
    return current
}

function isSecretParam(name: string): boolean {
    const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/)
    return SECRET_PARAM.test(name) || words.some((word) => SECRET_PARAM_WORDS.has(word))
}

function nestedSignsIn(value: string, depth: number): boolean {
    if (!/[/?=&;]/.test(value)) return false
    if (depth === 0) return true
    return [value, `?${value}`].some((text) => !URL.canParse(text, NESTED_BASE) || signsSomeoneIn(new URL(text, NESTED_BASE), depth - 1))
}

/** Leans towards true: a page that is not offered costs a few typed letters, a kept sign-in link is a login on disk. */
function signsSomeoneIn(url: URL, depth = NESTED_URL_DEPTH): boolean {
    const path = decoded(url.pathname)
    if (path.includes(';')) return true
    const steps = [url.hostname.split('.')[0], ...path.split('/')].filter(Boolean)
    const step = steps.findIndex((part) => SIGN_IN_STEP.test(part))
    if (step >= 0 && (step < steps.length - 1 || url.search !== '')) return true
    return [...url.searchParams].some(([name, raw]) => {
        const value = decoded(raw)
        return isSecretParam(decoded(name)) || (RANDOM_VALUE.test(value) && !UUID.test(value)) || nestedSignsIn(value, depth)
    })
}

function showsLoneCode(title: string): boolean {
    const undated = DATES.reduce((text, date) => text.replace(date, ' · '), title)
    return (undated.match(LONE_NUMBER) ?? []).some((number) => {
        const groups = number.split(/\D/)
        return groups.join('').length >= LONE_CODE_DIGITS && (groups.length > 1 || number.length < LONE_ID_DIGITS)
    })
}

/** The title kept for a visit, empty when it may show a sign-in code. */
export function visitTitle(raw: string): string {
    const title = raw.replace(/\s+/g, ' ').trim()
    const plain = title.normalize('NFKC')
    if (ONLY_A_CODE.test(plain) || showsLoneCode(plain) || (SIGN_IN_TITLE.test(plain) && CODE_IN_TITLE.test(plain))) return ''
    return maskSecretLines([title], { joinLines: false }).lines[0].slice(0, TITLE_MAX)
}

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
    if (signsSomeoneIn(url)) return null
    const kept = url.toString()
    return maskSecretLines([kept, decoded(kept)], { joinLines: false }).masked > 0 ? null : kept
}

function readVisit(value: unknown): BrowserVisit | null {
    if (!value || typeof value !== 'object') return null
    const { url, title, count, at } = value as Partial<BrowserVisit>
    if (typeof url !== 'string' || visitUrl(url) !== url) return null
    if (typeof title !== 'string' || typeof count !== 'number' || !(count >= 1) || typeof at !== 'number' || !Number.isFinite(at)) return null
    return { url, title: visitTitle(title), count: Math.floor(count), at }
}

/** Pages opened in the Browser tab, for the address box's suggestions (c9df3270). This Mac only: one 0600 file, never the API. */
export class BrowserVisits {
    private readonly file: string
    private readonly unfinished: string
    private visits: Map<string, BrowserVisit>
    private timer: ReturnType<typeof setTimeout> | null = null

    constructor(dataDir: string, private readonly now: () => number = Date.now) {
        this.file = join(dataDir, FILE_NAME)
        this.unfinished = `${this.file}.tmp`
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
        const shown = visitTitle(title)
        if (!visit || !title.trim() || visit.title === shown) return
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
        rmSync(this.unfinished, { force: true })
    }

    flush(): void {
        if (!this.timer) return
        clearTimeout(this.timer)
        this.timer = null
        try {
            writeFileSync(this.unfinished, JSON.stringify([...this.visits.values()]), { mode: 0o600 })
            chmodSync(this.unfinished, 0o600)
            renameSync(this.unfinished, this.file)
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
