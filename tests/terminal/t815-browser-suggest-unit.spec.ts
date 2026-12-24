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
    expect(visitUrl('https://shop.example.com/item?stock=005930')).toBe('https://shop.example.com/item?stock=005930')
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
        'code as a UUID, no state': 'https://a.test/x?code=3fa1c5e0-971e-45df-a514-675b18af0085',
        'code named otherwise': 'https://a.test/x?authCode=4928',
        'sign-in callback': 'https://a.test/oauth/callback?x=1',
        'callback with a bare piece': 'https://a.test/sso/abc',
        'numeric magic link in the path': 'https://a.test/magic-link/492817',
        'short invite in the path': 'https://a.test/invite/ab12',
        'step joined to another word': 'https://a.test/account/resetPassword/ab',
        'encoded step': 'https://a.test/in%76ite/ab12',
        'sign-in host': 'https://login.a.test/ab12',
        'encoded path parameter': 'https://a.test/app%3Bjsessionid%3Dfixture',
        'path parameter encoded twice': 'https://a.test/app%253Bsid%253Dfixture',
        'nested without a host': `https://a.test/x?next=${encodeURIComponent('/cb?code=4928')}`,
        'nested query alone': `https://a.test/x?q=${encodeURIComponent('token=ab12')}`,
        'encoded twice': `https://a.test/?next=${encodeURIComponent(encodeURIComponent(`https://b.test/?access_token=${made(30)}`))}`
    }
    for (const [name, url] of Object.entries(signsIn)) expect.soft(visitUrl(url), name).toBeNull()
    for (const url of [
        'http://localhost:5173/cart?item=1', `https://github.com/a/b/commit/${madeHex(40)}`, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        `https://docs.google.com/document/d/${made(44)}/edit`, 'https://a.test/chat/3fa1c5e0-971e-45df-a514-675b18af0085',
        'https://a.test/p?project=3fa1c5e0-971e-45df-a514-675b18af0085', 'https://a.test/lessons/3?tab=notes', 'https://a.test/?state=open&page=2',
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

test('a title that shows a sign-in code is left out, its address stays', () => {
    const dir = dataDir()
    const file = path.join(dir, 'browser-visits.json')
    const visits = new BrowserVisits(dir)
    const titleOf = (url: string, title: string): string | undefined => {
        visits.note(url)
        visits.title(url, 'Plain page')
        visits.title(url, title)
        return visits.suggest('', 10_000).find((visit) => visit.url === url)?.title
    }
    for (const [i, title] of [
        'Verify your sign-in · Code: 731942', '인증번호 731942', '확인 코드: 7319', 'Your code is 731 942', 'OTP 731-942', '731942', 'Login code A7K9QX', '코드 ７３１９４２',
        'Your Acme number: 731942', '731942 입니다', 'Welcome back 731 942', 'Acme 7319-4200', 'G-731942', '7 3 1 9 4 2', '731–942 for Acme', '2026-12-22 · 731942', 'Room 12 34 731942',
        'Authenticate 7319', 'Two-step 73194', 'Step 2: A7K9QX'
    ].entries()) expect.soft(titleOf(`https://a.test/code-page-${i}`, title), title).toBe('')
    for (const [i, title] of [
        'PR #465 · End thread', '2026-12-22 회의록', 'Annual report 2026', 'VS Code 1.96', '코드 리뷰 가이드', 'Order 20261222 shipped', '장바구니 — 결제',
        '2026-12 결산', '2026.1.5 회의록', '22-12-2026 minutes', '2024-2026 계획', '1234 views', 'Ticket ABC123456', 'Build 1766400000123', 'Release 1.58.0'
    ].entries()) expect.soft(titleOf(`https://a.test/plain-${i}`, title), title).toBe(title)
    visits.flush()
    expect.soft(fs.readFileSync(file, 'utf8')).not.toMatch(/731942|731 942|731-942|731–942|7319|73194|7 3 1|A7K9QX/)
    fs.writeFileSync(file, JSON.stringify([{ url: 'https://a.test/old', title: 'Code: 731942', count: 1, at: 1 }]))
    expect.soft(new BrowserVisits(dir).suggest('', 8)).toEqual([{ url: 'https://a.test/old', title: '', count: 1, at: 1 }])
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
    expect(holding(/BrowserVisits\b|browser-visits\.json/)).toEqual(['main/browser/BrowserVisits.ts', 'main/browser/browserSetup.ts', 'main/phone/phoneInbox.ts'])
    // the phone's inbox takes the check of an address from there, not the history
    const inbox = fs.readFileSync(path.join(root, 'main/phone/phoneInbox.ts'), 'utf8')
    expect(inbox.match(/.*(?:BrowserVisits\b|browser-visits).*/g)).toEqual(["import { visitUrl } from '../browser/BrowserVisits'"])
    expect(holding(/browser-suggest'|browser-clear-visits'/)).toEqual(['main/browser/browserSetup.ts', 'preload/index.ts'])
    expect(holding(/browser\.(?:suggest|clearVisits)\(/)).toEqual(['renderer/src/components/Browser/AddressSuggestions.tsx'])
})
