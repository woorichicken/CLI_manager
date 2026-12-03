import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { browseQuery, browseUrl, GITHUB_API_BASE, parseBrowseAnswer, PLUGIN_BROWSE_PER_PAGE, searchPlugins } from '../../src/main/plugins/pluginBrowse'
import { installedGithubRepos, PLUGIN_BROWSE_TOPIC, type PluginSource } from '../../src/shared/plugins'

/**
 * T257 — Settings › Plugins › Browse in main (decision 0019), Electron-free:
 *
 *  - the request: the topic always first, the typed words on one line, operators that would drop the topic removed,
 *    sort and order, no token, no cookie, a generic client name
 *  - the answer: GitHub's fields as plain values (the real 12-03 answer — auth-queue), rows that are not repositories
 *    dropped, a description with markup kept as the text it is, 30 rows at most
 *  - refusals as one line: the real rate-limit answer (403 + `x-ratelimit-remaining: 0`, the wait from its reset),
 *    429, 422, offline, a timeout, an answer that is not JSON or not a search result; search off without a base
 *  - Installed: GitHub installs by repository, any case; folders never
 */

const FIXTURES = path.resolve(__dirname, '../fixtures/plugin-browse')
const realAnswer = (): unknown => JSON.parse(fs.readFileSync(path.join(FIXTURES, 'search-topic-2026-12-03.json'), 'utf8'))
const rateLimited = (): { status: number; headers: Record<string, string>; body: unknown } =>
    JSON.parse(fs.readFileSync(path.join(FIXTURES, 'rate-limited-2026-12-03.json'), 'utf8'))

interface Seen {
    url: string
    headers: Record<string, string>
}

function fakeFetch(answer: (url: string) => Response | Promise<Response>, seen: Seen[] = []): typeof fetch {
    return (async (input: string | URL | Request, init?: RequestInit) => {
        const headers: Record<string, string> = {}
        new Headers(init?.headers).forEach((value, key) => (headers[key] = value))
        seen.push({ url: String(input), headers })
        return answer(String(input))
    }) as typeof fetch
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

test.describe('T257 plugin browse — the request', () => {
    test('the topic is always first; typed words on one line; operators that would widen the search are dropped', () => {
        expect(browseQuery('')).toBe(`topic:${PLUGIN_BROWSE_TOPIC}`)
        expect(browseQuery('  auth\n queue  ')).toBe(`topic:${PLUGIN_BROWSE_TOPIC} auth queue`)
        expect(browseQuery('x OR stars:>0')).toBe(`topic:${PLUGIN_BROWSE_TOPIC} x stars:>0`)
        expect(browseQuery('-topic:climanager-plugin NOT a AND b')).toBe(`topic:${PLUGIN_BROWSE_TOPIC} topic:climanager-plugin a b`)
        expect(browseQuery('a'.repeat(300)).length).toBe(`topic:${PLUGIN_BROWSE_TOPIC} `.length + 100)
    })

    test('the URL: search/repositories, sort, order desc, 30 a page', () => {
        const url = new URL(browseUrl(GITHUB_API_BASE, 'auth', 'updated'))
        expect(url.origin + url.pathname).toBe('https://api.github.com/search/repositories')
        expect(url.searchParams.get('q')).toBe(`topic:${PLUGIN_BROWSE_TOPIC} auth`)
        expect(url.searchParams.get('sort')).toBe('updated')
        expect(url.searchParams.get('order')).toBe('desc')
        expect(url.searchParams.get('per_page')).toBe(String(PLUGIN_BROWSE_PER_PAGE))
        expect(browseUrl('http://127.0.0.1:9/', '', 'stars')).toMatch(/^http:\/\/127\.0\.0\.1:9\/search\/repositories\?/)
    })

    test('no token, no cookie; a generic client name; an unknown sort is stars', async () => {
        const seen: Seen[] = []
        const answer = await searchPlugins('auth', 'bogus', { base: GITHUB_API_BASE, fetch: fakeFetch(() => json(realAnswer()), seen) })
        expect(answer.status).toBe('ok')
        expect(seen).toHaveLength(1)
        expect(new URL(seen[0].url).searchParams.get('sort')).toBe('stars')
        expect(Object.keys(seen[0].headers).sort()).toEqual(['accept', 'user-agent', 'x-github-api-version'])
        expect(seen[0].headers['user-agent']).toBe('CLI-Manager')
    })

    test('search off (the test mode without a fake server): no request at all', async () => {
        const seen: Seen[] = []
        const answer = await searchPlugins('', 'stars', { base: null, fetch: fakeFetch(() => json(realAnswer()), seen) })
        expect(answer).toMatchObject({ status: 'error', reason: 'off' })
        expect(seen).toHaveLength(0)
    })
})

test.describe('T257 plugin browse — the answer', () => {
    test('the real 12-03 answer: auth-queue with its own fields', async () => {
        const answer = await searchPlugins('', 'stars', { base: GITHUB_API_BASE, fetch: fakeFetch(() => json(realAnswer())) })
        expect(answer).toEqual({
            status: 'ok',
            total: 1,
            incomplete: false,
            items: [
                {
                    repo: 'woorichicken/auth-queue',
                    owner: 'woorichicken',
                    name: 'auth-queue',
                    description: 'A human-auth queue for AI agents (CAPTCHA, QR, phone checks are done by a person) — with a CLI Manager plugin',
                    stars: 0,
                    pushedAt: '2026-12-03T03:03:52Z',
                    archived: false
                }
            ]
        })
    })

    test('rows that are not repositories are dropped; markup stays text; long text is cut; duplicates once', () => {
        const parsed = parseBrowseAnswer({
            total_count: 7,
            incomplete_results: true,
            items: [
                { full_name: 'a/b', description: '<img src=x onerror=alert(1)> <b>bold</b>\n  next', stargazers_count: 12.7, pushed_at: 'not a date' },
                { full_name: 'A/B', description: 'same repo, other case' },
                { full_name: '../etc', description: 'path' },
                { full_name: 'a/b/c' },
                { full_name: 'javascript:alert(1)/x' },
                null,
                'text',
                { full_name: 'o/long', description: 'x'.repeat(400), stargazers_count: -3, archived: true }
            ]
        })
        expect(parsed?.incomplete).toBe(true)
        expect(parsed?.total).toBe(7)
        expect(parsed?.items.map((item) => item.repo)).toEqual(['a/b', 'o/long'])
        expect(parsed?.items[0]).toMatchObject({ description: '<img src=x onerror=alert(1)> <b>bold</b> next', stars: 12, pushedAt: null, archived: false })
        expect(parsed?.items[1].description).toHaveLength(300)
        expect(parsed?.items[1]).toMatchObject({ stars: 0, archived: true })
    })

    test('at most 30 rows; total never below the rows shown', () => {
        const items = Array.from({ length: 45 }, (_, i) => ({ full_name: `o/r${i}` }))
        const parsed = parseBrowseAnswer({ total_count: 'many', items })
        expect(parsed?.items).toHaveLength(PLUGIN_BROWSE_PER_PAGE)
        expect(parsed?.total).toBe(PLUGIN_BROWSE_PER_PAGE)
        expect(parseBrowseAnswer({ total_count: 0, items: [] })).toEqual({ total: 0, items: [], incomplete: false })
    })
})

test.describe('T257 plugin browse — refusals are one line', () => {
    test('the real rate-limit answer: 403 with remaining 0 → the limit and the wait from its reset', async () => {
        const fixture = rateLimited()
        const reset = Number(fixture.headers['x-ratelimit-reset'])
        const answer = await searchPlugins('', 'stars', {
            base: GITHUB_API_BASE,
            fetch: fakeFetch(() => json(fixture.body, fixture.status, fixture.headers)),
            now: () => (reset - 37) * 1000 - 400
        })
        expect(answer).toEqual({ status: 'error', reason: 'rate_limited', message: 'GitHub allows 10 searches a minute without signing in. Try again in 38s.' })
        // GitHub's own message names the caller's IP — it is never shown
        expect(JSON.stringify(answer)).not.toContain('192.0.2.1')
    })

    test('429 with Retry-After; a 403 whose body names the limit without headers; a reset already past', async () => {
        const after = await searchPlugins('', 'stars', { base: GITHUB_API_BASE, fetch: fakeFetch(() => json({ message: 'slow down' }, 429, { 'x-ratelimit-remaining': '0', 'retry-after': '20' })) })
        expect(after).toMatchObject({ reason: 'rate_limited', message: 'GitHub allows 10 searches a minute without signing in. Try again in 20s.' })
        const body = await searchPlugins('', 'stars', { base: GITHUB_API_BASE, fetch: fakeFetch(() => json({ message: 'API rate limit exceeded for x.' }, 403)) })
        expect(body).toMatchObject({ reason: 'rate_limited', message: 'GitHub allows 10 searches a minute without signing in. Try again in a minute.' })
        const past = await searchPlugins('', 'stars', {
            base: GITHUB_API_BASE,
            fetch: fakeFetch(() => json({}, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '100' })),
            now: () => 200_000
        })
        expect(past).toMatchObject({ reason: 'rate_limited', message: 'GitHub allows 10 searches a minute without signing in. Try again in a minute.' })
    })

    test('other refusals: 403 without a limit, 422, 503', async () => {
        for (const status of [403, 422, 503]) {
            const answer = await searchPlugins('', 'stars', { base: GITHUB_API_BASE, fetch: fakeFetch(() => json({ message: 'Validation Failed' }, status)) })
            expect(answer).toEqual({ status: 'error', reason: 'refused', message: `GitHub refused the search (HTTP ${status}).` })
        }
    })

    test('offline and a timeout', async () => {
        const offline = await searchPlugins('', 'stars', {
            base: GITHUB_API_BASE,
            fetch: fakeFetch(() => {
                throw new TypeError('fetch failed')
            })
        })
        expect(offline).toEqual({ status: 'error', reason: 'offline', message: 'Could not reach GitHub — check the connection.' })
        const slow = await searchPlugins('', 'stars', {
            base: GITHUB_API_BASE,
            timeoutMs: 1_200,
            fetch: ((_url: string, init?: RequestInit) =>
                new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)))) as typeof fetch
        })
        expect(slow).toEqual({ status: 'error', reason: 'offline', message: 'GitHub did not answer in 1s.' })
    })

    test('an answer that is not JSON, or not a search result', async () => {
        for (const body of ['<html>captive portal</html>', '{"items": "no"}', 'null']) {
            const answer = await searchPlugins('', 'stars', { base: GITHUB_API_BASE, fetch: fakeFetch(() => json(body)) })
            expect(answer).toMatchObject({ status: 'error', reason: 'bad_response' })
        }
    })
})

test.describe('T257 plugin browse — Installed', () => {
    test('GitHub installs by repository in any case; folder installs are never a match', () => {
        const plugins: { source: PluginSource }[] = [
            { source: { kind: 'github', repo: 'WooriChicken/Auth-Queue', commit: 'a'.repeat(40) } },
            { source: { kind: 'folder', path: '/Users/x/auth-queue' } }
        ]
        const repos = installedGithubRepos(plugins)
        expect([...repos]).toEqual(['woorichicken/auth-queue'])
        expect(repos.has('woorichicken/auth-queue')).toBe(true)
        expect(installedGithubRepos([{ source: { kind: 'folder', path: '/a/auth-queue' } }]).size).toBe(0)
    })
})
