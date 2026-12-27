import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { maskSecretLines } from '../../src/main/maskSecrets'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PHONE_STAR_TEXT_MAX, PHONE_STARS_MAX, type PhoneStarsAround } from '../../src/main/phone/phoneStars'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import { StarredMessages, type StarredMessagesDeps } from '../../src/main/StarredMessages'
import { StarStore, type StoredStar } from '../../src/main/StarStore'
import type { PhoneStarsResponse } from '../../src/shared/phoneStars'
import type { TerminalSession } from '../../src/shared/types'

/**
 * T1600 — the starred messages on the phone (decision 0032, amended 2026-12-26), over a real PhoneServer and star file: a phone
 * that may look reads the list and the kept words, no phone writes any of it, and a star whose session the phone could not
 * have seen is only counted. Fails on the code before, which has no such routes.
 */

const KEY = `sk-${'a1B2'.repeat(6)}`
const ROUTE = '/api/phone/stars'
const SHOP = '/w/shop'
const WORKSPACE = 'w-shop'

const star = (id: string, more: Partial<StoredStar> = {}): StoredStar => ({
    id, starredAt: 1, agent: 'claude', conversationId: `c-${id}`, role: 'assistant', turnTs: null, turnIndex: 0, words: { hash: 1, length: 1 },
    saidAt: '2026-12-20T01:00:00.000Z', preview: `begins ${id}`, text: `the whole of ${id}`, sessionId: `was-${id}`, sessionName: 'Orders', workspaceName: 'shop', workspaceId: WORKSPACE, listedWhenClosed: true, cwd: SHOP, ...more
})
const holds = (id: string, conversationId: string, more: Partial<TerminalSession> = {}): TerminalSession => ({ id, name: id, cwd: SHOP, type: 'regular', cliSessionId: conversationId, ...more }) as TerminalSession

let around: PhoneStarsAround
let server: PhoneServer
let devices: PhoneDevices
let base = ''
let data = ''
const starFile = (): string => path.join(data, 'starred-messages.json')

async function serve(stars: StoredStar[]): Promise<void> {
    fs.writeFileSync(starFile(), JSON.stringify({ version: 1, stars }), { mode: 0o600 })
    const kept = new StarredMessages({ store: new StarStore(starFile()) } as unknown as StarredMessagesDeps)
    const mask = (lines: string[]): string[] => maskSecretLines(lines, { joinLines: false }).lines
    server = new PhoneServer({
        devices, push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined },
        tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null }, staticDir: data, onStateChange: () => undefined,
        statusPoller: { start: () => undefined, stop: () => undefined }, listSessions: () => ({ sessions: [], sessionFolders: [] }), sessionExists: () => false,
        conversation: {}, maskLine: (text: string) => mask([text])[0], maskLines: mask, recordPhoneInput: () => undefined, terminals: {}, subscribeConversation: () => () => undefined,
        stars: { list: () => kept.list(), text: (id: string) => kept.text(id), around: () => around }
    } as never)
    base = `http://127.0.0.1:${(await server.apply({ enabled: true, port: 0 } as never)).port}`
}
const pairAs = (role: 'drive' | 'watch'): { cookie: string; id: string } => {
    const paired = devices.pair(devices.startPairing(role).code, role)
    if ('error' in paired) throw new Error(paired.error)
    return { cookie: `climanager_phone=${paired.token}`, id: paired.device.id }
}
const ask = (route: string, cookie?: string, init: RequestInit = {}) => fetch(`${base}${ROUTE}${route}`, { ...init, headers: { ...(cookie ? { cookie } : {}), ...(init.headers as Record<string, string>) } })
const list = async (cookie: string): Promise<PhoneStarsResponse> => (await ask('', cookie)).json() as Promise<PhoneStarsResponse>

test.beforeEach(() => {
    data = fs.mkdtempSync(path.join(os.tmpdir(), 't1600-'))
    devices = new PhoneDevices(path.join(data, 'devices.json'))
    around = { stored: [], listed: new Map(), workspaces: new Set([WORKSPACE]) }
})
test.afterEach(() => {
    server.stop()
    fs.rmSync(data, { recursive: true, force: true })
})

test('T1600 who reads: every paired phone, from its own page; no other, and none that was disconnected', async () => {
    await serve([star('a')])
    for (const route of ['', '/a']) {
        expect((await ask(route)).status, 'not paired').toBe(401)
        expect((await ask(route, 'climanager_phone=made-up')).status, 'a made-up token').toBe(401)
        for (const role of ['drive', 'watch'] as const) {
            const { cookie, id } = pairAs(role)
            expect((await ask(route, cookie)).status, role).toBe(200)
            expect((await ask(route, cookie, { headers: { origin: 'https://evil.example' } })).status).toBe(403)
            expect((await ask(route, cookie, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403)
            devices.revoke(id)
            const refused = await ask(route, cookie)
            expect(refused.status, `${role}, disconnected`).toBe(401)
            expect(await refused.text()).not.toMatch(/begins|whole/)
        }
    }
})

test('T1600 nothing is written: both kinds of phone are refused, and the file stays as it was', async () => {
    await serve([star('a', { note: 'mine' })])
    const before = fs.readFileSync(starFile(), 'utf8')
    for (const role of ['drive', 'watch'] as const) {
        const { cookie } = pairAs(role)
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
            for (const route of ['', '/a', '/a/note', '/a/star', '/a/restore']) {
                const answer = await ask(route, cookie, { method, headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ note: 'x', sessionId: 'was-a' }) })
                expect([403, 404, 405], `${role} ${method} ${route || '/'} → ${answer.status}`).toContain(answer.status)
                if (route === '' || route === '/a') expect(answer.status).not.toBe(404)
            }
        expect((await list(cookie)).stars).toMatchObject([{ id: 'a', note: 'mine' }])
    }
    expect(fs.readFileSync(starFile(), 'utf8')).toBe(before)
})

test('T1600 which stars: those of a session the phone lists, and closed ones on record as listed', async () => {
    around = {
        stored: [holds('open', 'c-open'), holds('unlisted', 'c-unlisted'), { ...holds('mini', 'x'), cliSessionId: undefined, remote: { host: 'mini', conversation: { agent: 'claude', id: 'c-mini-open' } } } as TerminalSession],
        listed: new Map([['open', { sessionName: 'Orders, renamed', workspaceName: 'shop' }], ['mini', { sessionName: 'On the mini', workspaceName: 'Mini' }]]),
        workspaces: new Set([WORKSPACE])
    }
    await serve([
        star('open'), star('closed'), star('mini-open', { remoteHost: 'mini', cwd: undefined }),
        star('unlisted'), star('mini-closed', { remoteHost: 'mini', cwd: undefined }), star('workspace-hidden', { workspaceId: 'w-play' }), star('not-listed', { listedWhenClosed: undefined }), star('older', { workspaceId: undefined }),
        // the same conversation id on this Mac is another conversation
        star('mini-copy', { conversationId: 'c-mini-open' })
    ])
    for (const role of ['drive', 'watch'] as const) {
        const { cookie } = pairAs(role)
        const answer = await list(cookie)
        expect(answer.stars.map((row) => [row.id, row.sessionId, row.sessionName])).toEqual([['open', 'open', 'Orders, renamed'], ['closed', null, 'Orders'], ['mini-open', 'mini', 'On the mini'], ['mini-copy', null, 'Orders']])
        expect(answer).toMatchObject({ older: 0, macOnly: 5 })
        for (const id of ['open', 'closed', 'mini-open']) expect(await (await ask(`/${id}`, cookie)).json()).toEqual({ text: `the whole of ${id}` })
        const nobody = await ask('/nobody', cookie)
        const answered = await nobody.text()
        expect([nobody.status, answered.includes('whole')]).toEqual([404, false])
        for (const id of ['unlisted', 'mini-closed', 'workspace-hidden', 'not-listed', 'older', '%E0%A4%A']) {
            const refused = await ask(`/${id}`, cookie)
            expect([refused.status, await refused.text()], `${id}: as if there were no such star`).toEqual([404, answered])
        }
    }
})

test('T1600 what leaves: no conversation, folder or host, every text masked, a sign-in address not to a view-only phone', async () => {
    const signIn = 'https://app.example.com/invite/42'
    await serve([star('a', {  note: `note ${KEY}`, sessionName: `Orders ${KEY}`, workspaceName: `shop ${KEY}`, role: 'user', from: `Lead ${KEY}`, text: `first\n${KEY}\n\nopen ${signIn} now` })])
    const [drive, watch] = [pairAs('drive').cookie, pairAs('watch').cookie]
    const row = (await list(drive)).stars[0]
    expect(row).toEqual({ id: 'a', by: 'Lead [REDACTED]', saidAt: Date.parse('2026-12-20T01:00:00.000Z'), preview: 'first\n[REDACTED]', note: 'note [REDACTED]', sessionName: 'Orders [REDACTED]', workspaceName: 'shop [REDACTED]', sessionId: null })
    expect(await (await ask('/a', drive)).json()).toEqual({ text: `first\n[REDACTED]\n\nopen ${signIn} now` })
    expect(await (await ask('/a', watch)).json()).toEqual({ text: 'first\n[REDACTED]\n\nopen (link) now' })
})

test('T1600 one answer has a limit: the newest stars, and so much of one message', async () => {
    const many = Array.from({ length: PHONE_STARS_MAX + 30 }, (_, index) => star(`n${index}`, { starredAt: 10_000 - index }))
    await serve([...many, star('long', { text: `${'가'.repeat(PHONE_STAR_TEXT_MAX - 1)}😀 and on` })])
    const { cookie } = pairAs('watch')
    const answer = await list(cookie)
    expect(answer.stars).toHaveLength(PHONE_STARS_MAX)
    expect(answer.stars[0].id).toBe('n0')
    expect(answer).toMatchObject({ older: 31, macOnly: 0 })
    const { text } = (await (await ask('/long', cookie)).json()) as { text: string }
    expect(text).toBe('가'.repeat(PHONE_STAR_TEXT_MAX - 1))
})
