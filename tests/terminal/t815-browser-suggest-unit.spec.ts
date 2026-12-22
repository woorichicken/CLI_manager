import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { BrowserVisits, BROWSER_VISITS_MAX, visitUrl } from '../../src/main/browser/BrowserVisits'
import { portSuggestions, rankVisits, type BrowserVisit } from '../../src/shared/browser'

/**
 * T815 — fb-1222 c9df3270: the Browser's address suggestions. What is kept (http(s) only, no login, no fragment, nothing
 * that reads as a secret), the 0600 file, the cap, Clear history, the order, and this Mac's servers beside them.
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
    visits.clear()
    expect(fs.existsSync(file)).toBe(false)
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
