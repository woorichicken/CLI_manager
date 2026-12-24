import {
    PLUGIN_BROWSE_QUERY_MAX,
    PLUGIN_BROWSE_TOPIC,
    type PluginBrowseItem,
    type PluginBrowseResult,
    type PluginBrowseSort
} from '../../shared/plugins'
import { cutText } from '../../shared/cutText'

/**
 * Settings › Plugins › Browse (decision 0019): GitHub's repository search for the topic `climanager-plugin`, signed
 * out. Called only when the person opens Browse, searches or changes the order — never at start-up, never on a timer.
 * Nothing here is cached or kept; nothing is fetched per row (the manifest is read by the installer after the clone).
 *
 * No Electron here: the unit test runs it on Node with a fake `fetch`.
 */

export const GITHUB_API_BASE = 'https://api.github.com'
export const PLUGIN_BROWSE_TIMEOUT_MS = 10_000
export const PLUGIN_BROWSE_PER_PAGE = 30
const DESCRIPTION_MAX = 300
/** GitHub's own spelling of `owner/name` — anything else in an answer is dropped, not shown. */
const FULL_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/
/** Search operators that would widen the search beyond the topic. */
const OPERATORS = new Set(['OR', 'AND', 'NOT'])

/** The `q` parameter: the topic, then the typed words on one line — without operators that would drop the topic. */
export function browseQuery(typed: string): string {
    const words = typed
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, PLUGIN_BROWSE_QUERY_MAX)
        .split(' ')
        .map((word) => word.replace(/^-+/, ''))
        .filter((word) => word && !OPERATORS.has(word))
    return [`topic:${PLUGIN_BROWSE_TOPIC}`, ...words].join(' ')
}

export function browseUrl(base: string, typed: string, sort: PluginBrowseSort): string {
    const params = new URLSearchParams({ q: browseQuery(typed), sort, order: 'desc', per_page: String(PLUGIN_BROWSE_PER_PAGE) })
    return `${base.replace(/\/+$/, '')}/search/repositories?${params.toString()}`
}

const oneLine = (value: unknown, max: number): string | null => {
    if (typeof value !== 'string') return null
    const text = value.replace(/\s+/g, ' ').trim()
    if (!text) return null
    return text.length > max ? `${cutText(text, max - 1)}…` : text
}

/** One search answer's rows: GitHub's fields read as plain values; a row that is not a repository is dropped. */
export function parseBrowseAnswer(body: unknown): { total: number; items: PluginBrowseItem[]; incomplete: boolean } | null {
    if (!body || typeof body !== 'object') return null
    const answer = body as { total_count?: unknown; items?: unknown; incomplete_results?: unknown }
    if (!Array.isArray(answer.items)) return null
    const items: PluginBrowseItem[] = []
    const seen = new Set<string>()
    for (const raw of answer.items.slice(0, PLUGIN_BROWSE_PER_PAGE)) {
        if (!raw || typeof raw !== 'object') continue
        const row = raw as Record<string, unknown>
        const repo = typeof row.full_name === 'string' ? row.full_name : ''
        if (!FULL_NAME.test(repo) || seen.has(repo.toLowerCase())) continue
        seen.add(repo.toLowerCase())
        const [owner, name] = repo.split('/')
        const stars = typeof row.stargazers_count === 'number' && Number.isFinite(row.stargazers_count) ? Math.max(0, Math.floor(row.stargazers_count)) : 0
        const pushedAt = typeof row.pushed_at === 'string' && !Number.isNaN(Date.parse(row.pushed_at)) ? row.pushed_at : null
        items.push({ repo, owner, name, description: oneLine(row.description, DESCRIPTION_MAX), stars, pushedAt, archived: row.archived === true })
    }
    const total = typeof answer.total_count === 'number' && Number.isFinite(answer.total_count) ? Math.max(items.length, Math.floor(answer.total_count)) : items.length
    return { total, items, incomplete: answer.incomplete_results === true }
}

/** The refusal line for a GitHub answer that is not 200. Rate limits come back as 403 or 429 with `x-ratelimit-remaining: 0`. */
export function refusalOf(status: number, header: (name: string) => string | null, bodyText: string, now: number): PluginBrowseResult {
    const limited = (status === 403 || status === 429) && (header('x-ratelimit-remaining') === '0' || /rate limit/i.test(bodyText))
    if (limited) {
        const limit = header('x-ratelimit-limit') ?? '10'
        const reset = Number(header('x-ratelimit-reset'))
        const retryAfter = Number(header('retry-after'))
        const wait = Number.isFinite(reset) && reset > 0 ? Math.ceil(reset - now / 1000) : Number.isFinite(retryAfter) ? retryAfter : NaN
        const when = Number.isFinite(wait) && wait > 0 ? ` Try again in ${wait}s.` : ' Try again in a minute.'
        return { status: 'error', reason: 'rate_limited', message: `GitHub allows ${limit} searches a minute without signing in.${when}` }
    }
    return { status: 'error', reason: 'refused', message: `GitHub refused the search (HTTP ${status}).` }
}

export interface BrowseDeps {
    /** https://api.github.com, or a local server in the test mode; null: search is off (test mode without one) */
    base: string | null
    fetch?: typeof fetch
    timeoutMs?: number
    now?: () => number
}

export async function searchPlugins(typed: unknown, sort: unknown, deps: BrowseDeps): Promise<PluginBrowseResult> {
    if (!deps.base) return { status: 'error', reason: 'off', message: 'Search is off here.' }
    const order: PluginBrowseSort = sort === 'updated' ? 'updated' : 'stars'
    const url = browseUrl(deps.base, typeof typed === 'string' ? typed : '', order)
    const timeoutMs = deps.timeoutMs ?? PLUGIN_BROWSE_TIMEOUT_MS
    let response: Response
    try {
        // no token and no cookie: the search works signed out (0019); a generic client name, nothing about the person
        response = await (deps.fetch ?? fetch)(url, {
            headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'CLI-Manager', 'X-GitHub-Api-Version': '2022-11-28' },
            signal: AbortSignal.timeout(timeoutMs)
        })
    } catch (error) {
        const timedOut = (error as Error)?.name === 'TimeoutError'
        return {
            status: 'error',
            reason: 'offline',
            message: timedOut ? `GitHub did not answer in ${Math.round(timeoutMs / 1000)}s.` : 'Could not reach GitHub — check the connection.'
        }
    }
    let text = ''
    try {
        text = await response.text()
    } catch {
        return { status: 'error', reason: 'offline', message: 'The answer from GitHub was cut off.' }
    }
    if (response.status !== 200) return refusalOf(response.status, (name) => response.headers.get(name), text, (deps.now ?? Date.now)())
    let body: unknown
    try {
        body = JSON.parse(text)
    } catch {
        return { status: 'error', reason: 'bad_response', message: 'GitHub answered with something that is not a search result.' }
    }
    const parsed = parseBrowseAnswer(body)
    if (!parsed) return { status: 'error', reason: 'bad_response', message: 'GitHub answered with something that is not a search result.' }
    return { status: 'ok', ...parsed }
}
