import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { BrowserVisits, BROWSER_VISITS_MAX, visitUrl } from '../../src/main/browser/BrowserVisits'
import { portSuggestions, rankVisits, type BrowserVisit } from '../../src/shared/browser'

/**
 * T815 — fb-1222 c9df3270: the Browser's address suggestions. What is kept (http(s) only, no login, no fragment, nothing
 * that reads as a secret or signs someone in), the 0600 file, the cap, Clear history, the order, this Mac's servers beside
 * them, and that nothing but this Mac's window reads it.
 *
 * Fails on origin/main: no such module.
 */

const DAY = 24 * 60 * 60 * 1000
const dirs: string[] = []
const dataDir = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t815-'))
    dirs.push(dir)
    return dir
}
test.afterAll(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }) })

test('what a visit keeps', () => {
    expect(visitUrl('https://example.com/a?b=1#part')).toBe('https://example.com/a?b=1')
    expect(visitUrl('https://june:pw@example.com/')).toBe('https://example.com/')
    expect(visitUrl('http://localhost:5173/')).toBe('http://localhost:5173/')
    expect(visitUrl('https://shop.example.com/item?code=005930')).toBe('https://shop.example.com/item?code=005930')
    for (const refused of [
        'about:blank', 'file:///etc/hosts', 'javascript:alert(1)', 'not a url',
        'https://example.com/cb?code=abc&state=xyz', 'https://example.com/?access_token=abc', 'https://example.com/login?ticket=ST-1',
        `https://example.com/?api_key=${'k'.repeat(24)}`, `https://example.com/?password=${'hunter'.repeat(3)}`,
        `https://example.com/?q=${encodeURIComponent(`token=${'z9'.repeat(12)}`)}`, `https://example.com/${'a'.repeat(3000)}`
    ]) expect(visitUrl(refused), refused.slice(0, 80)).toBeNull()
})

const made = (length: number, letters = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'): string =>
    Array.from({ length }, (_, i) => letters[(i * 37 + 18) % letters.length]).join('')
const madeHex = (length: number): string => made(length, '0123456789abcdef')

test('a link that signs someone in is not kept, whatever its parameter is called', () => {
    const signsIn: Record<string, string> = {
        'magic link': `https://a.test/magic?t=${made(43)}`,
        'random value under any name': `https://a.test/open?x=${made(32)}`,
        'reset link in the path': `https://a.test/reset-password/${made(43)}`,
        'invite in the path': `https://a.test/team/invite/${madeHex(40)}`,
        'short code on a verify page': 'https://a.test/verify?code=492817',
        'OAuth code alone': `https://a.test/cb?code=${made(30)}`,
        'one-time password': 'https://a.test/step?otp=492817',
        'session id': 'https://a.test/?PHPSESSID=abc123',
        'session id in the path': `https://a.test/x;jsessionid=${madeHex(32)}`,
        'short password': 'https://a.test/?pwd=hunter22',
        'signed file': `https://a.blob.core.windows.net/c/f?sv=2024&sig=${made(43)}%3D`,
        'signature': 'https://a.test/f?Signature=abc',
        'nested in another address': `https://a.test/?next=${encodeURIComponent(`https://b.test/reset/${made(40)}`)}`,
        'encoded twice': `https://a.test/?next=${encodeURIComponent(encodeURIComponent(`https://b.test/?access_token=${made(30)}`))}`
    }
    for (const [name, url] of Object.entries(signsIn)) expect.soft(visitUrl(url), name).toBeNull()
    for (const url of [
        'http://localhost:5173/cart?item=1', `https://github.com/a/b/commit/${madeHex(40)}`, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        `https://docs.google.com/document/d/${made(44)}/edit`, 'https://a.test/chat/3fa1c5e0-971e-45df-a514-675b18af0085',
        'https://a.test/p?project=3fa1c5e0-971e-45df-a514-675b18af0085', 'https://a.test/docs/reset/overview', 'https://a.test/?state=open&page=2',
        'https://a.test/s?q=token+limits', 'https://a.test/s?next=https%3A%2F%2Fb.test%2Fdocs'
    ]) expect.soft(visitUrl(url), url).not.toBeNull()
})

test('counted, titled, saved for this account only, read back, cleared', () => {
    const dir = dataDir()
    const file = path.join(dir, 'browser-visits.json')
    let now = 1_000_000
    const visits = new BrowserVisits(dir, () => now)
    visits.note('http://localhost:5173/')
    now += 5
    visits.note('http://localhost:5173/#section')
    visits.title('http://localhost:5173/', '  Checkout \n app ')
    visits.title('http://localhost:9999/', 'never opened')
    visits.note('https://example.com/?access_token=abc')
    visits.flush()
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([{ url: 'http://localhost:5173/', title: 'Checkout app', count: 2, at: 1_000_005 }])
    expect(new BrowserVisits(dir, () => now).suggest('checkout', 8)).toHaveLength(1)
    fs.writeFileSync(`${file}.tmp`, 'a save that did not finish')
    visits.note('http://localhost:5173/again')
    visits.clear()
    visits.flush()
    expect(fs.readdirSync(dir)).toEqual([])
    expect(visits.suggest('', 8)).toEqual([])
})

test('a damaged or hand-edited file gives only what is sound', () => {
    const dir = dataDir()
    const file = path.join(dir, 'browser-visits.json')
    fs.writeFileSync(file, '{broken')
    expect(new BrowserVisits(dir).suggest('', 8)).toEqual([])
    fs.writeFileSync(file, JSON.stringify([
        { url: 'https://ok.example/', title: 'ok', count: 1, at: 1 }, { url: 'file:///etc/hosts', title: 'x', count: 1, at: 1 },
        { url: 'https://user:pw@bad.example/', title: 'x', count: 1, at: 1 }, { url: 'https://count.example/', title: 'x', count: 'many', at: 1 }, null
    ]))
    expect(new BrowserVisits(dir).suggest('', 8).map((visit) => visit.url)).toEqual(['https://ok.example/'])
})

test('the cap drops the least used', () => {
    let now = 1_000
    const visits = new BrowserVisits(dataDir(), () => now)
    visits.note('https://often.example/')
    visits.note('https://often.example/')
    for (let i = 0; i < BROWSER_VISITS_MAX + 20; i++) {
        now += 1
        visits.note(`https://example.com/${i}`)
    }
    const kept = visits.suggest('', 10_000).map((visit) => visit.url)
    expect(kept).toHaveLength(BROWSER_VISITS_MAX)
    expect(kept).toContain('https://often.example/')
    expect(kept).not.toContain('https://example.com/0')
})

test('order and words', () => {
    const now = 100 * DAY
    const visit = (url: string, title: string, count: number, daysAgo: number): BrowserVisit => ({ url, title, count, at: now - daysAgo * DAY })
    const visits = [visit('https://old.example/', 'Old favourite', 10, 90), visit('https://docs.example/api', 'API docs', 3, 1), visit('https://new.example/', 'New docs', 1, 0)]
    expect(rankVisits(visits, '', 8, now).map((entry) => entry.title)).toEqual(['API docs', 'New docs', 'Old favourite'])
    expect(rankVisits(visits, 'DOCS api', 8, now).map((entry) => entry.title)).toEqual(['API docs'])
    expect(rankVisits(visits, 'docs', 1, now)).toHaveLength(1)
})

test('servers of this Mac: those in a folder, once, not one already offered', () => {
    const ports = [
        { port: 5173, command: 'node', cwd: '/Users/june/shop' }, { port: 5173, command: 'node', cwd: '/Users/june/shop' },
        { port: 7000, command: 'ControlCe', cwd: '/' }, { port: 5000, command: 'rapportd' }, { port: 3000, command: 'node', cwd: '/Users/june/api' }
    ]
    expect(portSuggestions(ports, '', []).map((entry) => [entry.label, entry.detail])).toEqual([['localhost:5173', 'node · shop'], ['localhost:3000', 'node · api']])
    expect(portSuggestions(ports, 'api', []).map((entry) => entry.url)).toEqual(['http://localhost:3000/'])
    expect(portSuggestions(ports, '', [{ url: 'http://localhost:5173/cart', title: 'Cart', count: 1, at: 1 }]).map((entry) => entry.label)).toEqual(['localhost:3000'])
})

test('the history has one reader: the window of this Mac', () => {
    const root = path.join(__dirname, '../../src')
    const holding = (word: RegExp): string[] => fs.readdirSync(root, { recursive: true, encoding: 'utf8' })
        .filter((file) => /\.tsx?$/.test(file) && word.test(fs.readFileSync(path.join(root, file), 'utf8'))).sort()
    expect(holding(/BrowserVisits\b|browser-visits\.json/)).toEqual(['main/browser/BrowserVisits.ts', 'main/browser/browserSetup.ts'])
    expect(holding(/browser-suggest'|browser-clear-visits'/)).toEqual(['main/browser/browserSetup.ts', 'preload/index.ts'])
    expect(holding(/browser\.(?:suggest|clearVisits)\(/)).toEqual(['renderer/src/components/Browser/AddressSuggestions.tsx'])
})
