import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import { MASK, maskSecretLines } from '../../src/main/maskSecrets'
import { readMentionItems } from '../../src/main/plugins/PluginManager'
import { phoneFileNames, phoneSessionMentions, PHONE_FILE_NAME_RESULTS } from '../../src/main/phone/phoneMentions'
import { sessionMentionsFor } from '../../src/renderer/src/utils/sessionMentions'
import type { SessionMention } from '../../src/shared/conversation'
import type { PluginMentionGroup } from '../../src/shared/plugins'
import type { SessionRelation, Workspace } from '../../src/shared/types'

/**
 * T260 — `@` in the phone's Chat box (phone gap ①, decision 0010 amended 2026-12-03), unit.
 *
 *  phoneSessionMentions: the Mac's «Sessions» group (sessionMentionsFor) over the stored values, the workspaces in
 *   the order the renderer loads them — itself and answer threads left out.
 *  phoneFileNames: names only, under the session's folder. Left out: what the protected list names (`.env`, keys,
 *   credentials, a secrets folder, `.git/config`), a link going outside the folder or to a protected file, a linked
 *   folder (never walked), the folders the Mac's search skips. NFD names come back NFC. Bounded in results and in
 *   entries looked at; empty for an empty query, a missing or protected folder. `..` finds nothing outside.
 *  GET /api/phone/chat/<id>/mentions|files?q= on a real PhoneServer: no cookie or revoked 401, another site's
 *   Origin or Sec-Fetch-Site 403, unknown session 404, view-only 200 with empty lists (nothing asked), a device
 *   revoked while the folder is walked 401.
 *  GET …/plugin-mentions?q=&trigger= and /api/phone/plugin-triggers (decision 0016 amended 2026-12-23): the same doors;
 *   words masked by the app's own mask (as the plugin wrote them, before they are cut), rows numbered by the route, an
 *   unknown trigger asks no plugin, a session closed while a plugin answers 404.
 */

const ws = (id: string, name: string, createdAt: number, sessions: Array<{ id: string; name: string }>, isHome = false): Workspace =>
    ({ id, name, path: `/tmp/${id}`, createdAt, ...(isHome ? { isHome } : {}), sessions: sessions.map((s) => ({ ...s, createdAt })) }) as unknown as Workspace

test.describe('T260 phoneSessionMentions', () => {
    const ME = 'me-0001'
    const workspaces = [
        // stored out of load order on purpose: the renderer sorts by createdAt (Home first)
        ws('w-late', 'Late', 30, [{ id: 'late-1', name: 'Late one' }]),
        ws('w-early', 'Early', 10, [
            { id: ME, name: 'Me' },
            { id: 'kid-1', name: 'Kid' },
            { id: 'thread-1', name: 'Me · thread' },
            { id: 'early-2', name: 'Early two' }
        ]),
        ws('w-mid', 'Mid', 20, [{ id: 'mid-1', name: 'Mid one' }]),
        // made last, loaded first: the renderer puts Home before the rest
        ws('w-home', 'Home', 99, [{ id: 'home-1', name: 'Home shell' }], true)
    ]
    const relations: SessionRelation[] = [
        { from: ME, to: 'kid-1', kind: 'opened', at: 1 },
        { from: ME, to: 'thread-1', kind: 'opened', at: 2, anchor: { turnTs: '2026-12-03T00:00:00.000Z' } }
    ]

    test('the Mac’s group: Below first, viewed next, then load order; never itself or a thread', () => {
        const got = phoneSessionMentions({ workspaces, relations, recentSessions: ['mid-1'], sessionId: ME, query: '' })
        expect(got.map((m) => m.id)).toEqual(['kid-1', 'mid-1', 'home-1', 'early-2', 'late-1'])
        expect(got[0]).toMatchObject({ relation: 'below', workspace: 'Early' })
        // the same as the Mac's transport over the renderer's (load-ordered) workspaces
        const sorted = [workspaces[3], workspaces[1], workspaces[2], workspaces[0]]
        expect(got).toEqual(sessionMentionsFor({ relations, sessionId: ME, workspaces: sorted, viewedIds: ['mid-1'] }))
        // the stored array is not sorted in place
        expect(workspaces.map((w) => w.id)).toEqual(['w-late', 'w-early', 'w-mid', 'w-home'])
    })

    test('a query filters by session or workspace name', () => {
        expect(phoneSessionMentions({ workspaces, relations, recentSessions: [], sessionId: ME, query: 'late' }).map((m) => m.id)).toEqual(['late-1'])
        expect(phoneSessionMentions({ workspaces, relations, recentSessions: [], sessionId: ME, query: 'early two' }).map((m) => m.id)).toEqual(['early-2'])
        expect(phoneSessionMentions({ workspaces, relations, recentSessions: [], sessionId: ME, query: 'thread' })).toEqual([])
    })
})

test.describe('T260 phoneFileNames', () => {
    let base = ''
    let home = ''
    let project = ''
    let outside = ''
    const touch = (file: string, text = 'x'): void => {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, text)
    }
    test.beforeAll(() => {
        base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't260-')))
        home = path.join(base, 'home')
        project = path.join(home, 'project')
        outside = path.join(base, 'outside')
        for (const f of ['notes-alpha.md', 'src/notes-beta.ts', '.notes-dot.md', 'README.md']) touch(path.join(project, f))
        // the protected list (0010)
        for (const f of ['.env', '.env.local', '.env.example', 'notes.pem', 'id_rsa', 'credentials.json', 'service-account-notes.json', '.secrets/notes-s.txt', 'config/.env/notes-e.txt'])
            touch(path.join(project, f))
        // what the Mac's search skips
        for (const f of ['node_modules/notes-nm.js', 'dist/notes-dist.js', '.hidden/notes-h.md', '.git/config']) touch(path.join(project, f))
        // links: inside to a file, outside, to a protected file, to a folder outside
        touch(path.join(outside, 'notes-out.md'))
        touch(path.join(outside, 'dir/notes-deep.md'))
        fs.symlinkSync(path.join(project, 'src/notes-beta.ts'), path.join(project, 'notes-in-link.ts'))
        fs.symlinkSync(path.join(outside, 'notes-out.md'), path.join(project, 'notes-out-link.md'))
        fs.symlinkSync(path.join(project, 'id_rsa'), path.join(project, 'notes-key-link.txt'))
        fs.symlinkSync(path.join(outside, 'dir'), path.join(project, 'notes-dir-link'))
        fs.symlinkSync(path.join(project, 'missing'), path.join(project, 'notes-broken-link.md'))
        // a decomposed Korean name, as a Mac disk hands it
        touch(path.join(project, '노트-메모.md'.normalize('NFD')))
        // the home folder's own key store, and one whose name has no dot (Library/Keychains)
        touch(path.join(home, '.ssh/notes-key'))
        touch(path.join(home, 'Library/Keychains/notes-k.db'))
        // links to files on the list by where they are, not by their own name
        fs.symlinkSync(path.join(project, '.git/config'), path.join(project, 'notes-gitcfg.txt'))
        fs.symlinkSync(path.join(project, '.secrets/notes-s.txt'), path.join(project, 'notes-secret-link.txt'))
        // the app's data folder, without a dot in its name, inside the session's folder
        touch(path.join(project, 'appdata/notes-app.txt'))
        fs.symlinkSync(path.join(project, 'appdata/notes-app.txt'), path.join(project, 'notes-app-link.txt'))
        // the session's folder behind a link, and a link to the home key store used as a session folder
        fs.symlinkSync(project, path.join(base, 'project-link'))
        fs.symlinkSync(path.join(home, '.ssh'), path.join(base, 'ssh-link'))
    })
    test.afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

    const search = (query: string, extra: Partial<Parameters<typeof phoneFileNames>[0]> = {}) => phoneFileNames({ root: project, query, home, ...extra })

    test('names only, relative, the protected list and skipped folders left out', async () => {
        const got = await search('notes')
        // the dot file is not on the list (0010 step 7 judges, as on the Mac); links to listed files are out (below)
        expect(got.sort()).toEqual(['.notes-dot.md', 'appdata/notes-app.txt', 'notes-alpha.md', 'notes-app-link.txt', 'notes-in-link.ts', 'src/notes-beta.ts'].sort())
        for (const name of got) expect(path.isAbsolute(name)).toBe(false)
        // `.env` itself never, the example that is written to be shared yes
        expect((await search('env')).sort()).toEqual(['.env.example'])
        expect(await search('id_rsa')).toEqual([])
        expect(await search('credentials')).toEqual([])
        expect(await search('pem')).toEqual([])
    })

    test('a folder the list names by a symlink in home is not walked where it really is', async () => {
        touch(path.join(home, 'dotfiles/kube/notes-cluster.txt'))
        fs.symlinkSync(path.join(home, 'dotfiles/kube'), path.join(home, '.kube'))
        try {
            expect(await phoneFileNames({ root: path.join(home, 'dotfiles'), query: 'notes', home })).toEqual([])
        } finally {
            fs.unlinkSync(path.join(home, '.kube'))
        }
    })

    test('a folder on the list without a dot is not walked: the home key store, the app’s data folder', async () => {
        expect(await phoneFileNames({ root: home, query: 'notes-k', home })).toEqual([])
        // the same folder off the list: found (the judgement, not the dot, kept it out above)
        expect(await phoneFileNames({ root: home, query: 'notes-k', home: path.join(base, 'elsewhere') })).toEqual(['Library/Keychains/notes-k.db'])
        expect(await search('notes-app', { protectedPlaces: [path.join(project, 'appdata')] })).toEqual([])
        expect((await search('notes-app')).sort()).toEqual(['appdata/notes-app.txt', 'notes-app-link.txt'])
    })

    test('links to a file on the list by its place: .git/config, a secrets folder, the app’s data folder', async () => {
        expect(await search('gitcfg')).toEqual([])
        expect(await search('secret-link')).toEqual([])
        // the app's data folder behind a link: judged where it really is
        fs.symlinkSync(path.join(project, 'appdata'), path.join(base, 'appdata-link'))
        expect(await search('notes-app', { protectedPlaces: [path.join(base, 'appdata-link')] })).toEqual([])
    })

    test('the session’s folder behind a link: the same names; a link to a key store: nothing', async () => {
        const viaLink = await phoneFileNames({ root: path.join(base, 'project-link'), query: 'notes-alpha', home })
        expect(viaLink).toEqual(['notes-alpha.md'])
        expect(await phoneFileNames({ root: path.join(base, 'project-link'), query: 'in-link', home })).toEqual(['notes-in-link.ts'])
        expect(await phoneFileNames({ root: path.join(base, 'ssh-link'), query: 'notes', home })).toEqual([])
    })

    test('links: a file inside yes; outside, protected, a folder or broken no', async () => {
        const got = await search('link')
        expect(got.sort()).toEqual(['notes-app-link.txt', 'notes-in-link.ts'])
        expect(await search('deep')).toEqual([])
        expect(await search('out')).toEqual([])
    })

    test('NFD names come back NFC and are found by the composed query', async () => {
        const got = await search('노트')
        expect(got).toEqual(['노트-메모.md'.normalize('NFC')])
        expect(got[0]).toBe(got[0].normalize('NFC'))
    })

    test('empty query, `..`, a missing or protected folder: nothing', async () => {
        expect(await search('')).toEqual([])
        expect(await search('..')).toEqual([])
        expect(await search('../outside')).toEqual([])
        expect(await search('notes', { root: path.join(base, 'nope') })).toEqual([])
        expect(await search('notes', { root: 'relative/path' })).toEqual([])
        expect(await search('notes', { root: path.join(home, '.ssh') })).toEqual([])
        // the home folder as the session's folder: its key store is not walked
        expect(await phoneFileNames({ root: home, query: 'notes-key', home })).toEqual([])
        // the app's own data folder is on the list too
        expect(await search('notes-alpha', { protectedPlaces: [project] })).toEqual([])
    })

    test('bounded: results and entries looked at', async () => {
        const many = path.join(base, 'many')
        for (let i = 0; i < PHONE_FILE_NAME_RESULTS + 15; i++) touch(path.join(many, `many-${String(i).padStart(2, '0')}.txt`))
        expect(await phoneFileNames({ root: many, query: 'many', home })).toHaveLength(PHONE_FILE_NAME_RESULTS)
        expect(await phoneFileNames({ root: many, query: 'many', home, limit: 5 })).toHaveLength(5)
        expect(await phoneFileNames({ root: many, query: 'many', home, maxVisits: 7 })).toHaveLength(7)
        // time, too: a search out of time stops with what it has (nothing, here)
        expect(await phoneFileNames({ root: many, query: 'many', home, maxMs: 0 })).toEqual([])
        // skipped folders count as entries looked at: a tree deeper than the bound stops
        const deep = path.join(base, 'deep')
        for (let i = 0; i < 10; i++) touch(path.join(deep, ...Array.from({ length: i + 1 }, (_, n) => `d${n}`), `deep-${i}.txt`))
        expect((await phoneFileNames({ root: deep, query: 'deep-', home, maxVisits: 6 })).length).toBeLessThan(10)
    })
})

test.describe('T260 phone server: GET /api/phone/chat/<id>/mentions|files', () => {
    let server: PhoneServer
    let base = ''
    let devices: PhoneDevices
    const asked: string[] = []
    let hold: { release: () => void } | null = null
    // made up, and put together here so that no scan takes this file for a leak
    const FAKE_KEY = ['ghp', 'Fake0Fake1Fake2Fake3Fake4Fake5'].join('_')
    const TITLE = 'Todos'
    const ROWS: unknown[] = [
        { id: '1', label: `Rotate ${FAKE_KEY}`, detail: `today ${FAKE_KEY}`, text: `Rotate ${FAKE_KEY} [standup:0b0f1a2c-1111-4222-8333-944455566677]` },
        { id: '2', label: 'Plain' }
    ]
    let title = TITLE
    let rows = ROWS
    const openSessions = new Set(['s1'])
    const MENTION: SessionMention = { id: 'other-1', name: 'Other', workspace: 'W', relation: 'below' }
    const pairAs = (role: 'drive' | 'watch', label: string): { cookie: string; id: string } => {
        const { code } = devices.startPairing(role)
        const paired = devices.pair(code, label)
        if ('error' in paired) throw new Error(paired.error)
        return { cookie: `climanager_phone=${paired.token}`, id: paired.device.id }
    }
    const get = (route: 'mentions' | 'files', cookie?: string, headers: Record<string, string> = {}, id = 's1', q = 'no') =>
        fetch(`${base}/api/phone/chat/${id}/${route}?q=${encodeURIComponent(q)}`, { headers: { ...(cookie ? { cookie } : {}), ...headers } })

    test.beforeAll(async () => {
        const data = fs.mkdtempSync(path.join(os.tmpdir(), 't260-server-'))
        devices = new PhoneDevices(path.join(data, 'devices.json'))
        server = new PhoneServer({
            devices,
            push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined } as never,
            tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null } as never,
            staticDir: data,
            onStateChange: () => undefined,
            statusPoller: { start: () => undefined, stop: () => undefined },
            listSessions: () => ({ sessions: [] }) as never,
            sessionExists: (id: string) => openSessions.has(id),
            conversation: {} as never,
            saveAttachment: () => ({ status: 'attached', path: '/tmp/x' }) as never,
            // as phoneSetup hands them over
            maskLine: (line: string) => maskSecretLines([line]).lines[0] ?? '',
            maskLines: (lines: string[]) => maskSecretLines(lines, { joinLines: false }).lines,
            recordPhoneInput: () => undefined,
            terminals: {} as never,
            subscribeConversation: () => () => undefined,
            pluginMentions: async (id: string, query: string, trigger: string, mask: (written: string) => string): Promise<PluginMentionGroup[]> => {
                asked.push(`plugins:${id}:${trigger}:${query}`)
                if (hold) await new Promise<void>((resolve) => (hold!.release = resolve))
                return [{ pluginId: 'todos', title, items: readMentionItems(rows, mask) }]
            },
            pluginTriggers: () => {
                asked.push('triggers')
                return ['&', '%']
            },
            sessionMentions: (id: string, query: string) => {
                asked.push(`mentions:${id}:${query}`)
                return [MENTION]
            },
            sessionFileNames: async (id: string, query: string) => {
                asked.push(`files:${id}:${query}`)
                if (hold) await new Promise<void>((resolve) => (hold!.release = resolve))
                return ['notes.md', 'src/a.ts']
            }
        } as never)
        const state = await server.apply({ enabled: true, port: 0 } as never)
        base = `http://127.0.0.1:${state.port}`
    })
    test.afterAll(() => server.stop())
    test.beforeEach(() => {
        asked.length = 0
        hold = null
        title = TITLE
        rows = ROWS
        openSessions.add('s1')
    })

    test('who may ask: no cookie or revoked 401, another site 403, unknown 404 — nothing asked', async () => {
        for (const route of ['mentions', 'files'] as const) {
            expect((await get(route)).status).toBe(401)
            const gone = pairAs('drive', 'Lost phone')
            devices.revoke(gone.id)
            expect((await get(route, gone.cookie)).status).toBe(401)
            const drive = pairAs('drive', 'Phone')
            expect((await get(route, drive.cookie, { origin: 'https://evil.example' })).status).toBe(403)
            expect((await get(route, drive.cookie, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
            expect((await get(route, drive.cookie, { 'sec-fetch-site': 'same-site' })).status).toBe(403)
            expect((await get(route, drive.cookie, { origin: 'null' })).status).toBe(403)
            expect((await get(route, drive.cookie, {}, 'nope')).status).toBe(404)
        }
        expect(asked).toEqual([])
    })

    test('view-only: empty lists, the Mac is not asked', async () => {
        const watch = pairAs('watch', 'Watcher')
        const m = await get('mentions', watch.cookie)
        expect(m.status).toBe(200)
        expect(await m.json()).toEqual({ sessions: [] })
        const f = await get('files', watch.cookie)
        expect(f.status).toBe(200)
        expect(await f.json()).toEqual({ files: [] })
        expect(asked).toEqual([])
    })

    test('a drive device gets the lists; its own page’s origin passes', async () => {
        const drive = pairAs('drive', 'Phone')
        const m = await get('mentions', drive.cookie, { origin: base, 'sec-fetch-site': 'same-origin' }, 's1', 'oth')
        expect(m.status).toBe(200)
        expect(await m.json()).toEqual({ sessions: [MENTION] })
        const f = await get('files', drive.cookie, {}, 's1', 'note')
        expect(await f.json()).toEqual({ files: ['notes.md', 'src/a.ts'] })
        expect(asked).toEqual(['mentions:s1:oth', 'files:s1:note'])
        // a long query is cut, not searched for whole
        asked.length = 0
        await get('mentions', drive.cookie, {}, 's1', 'x'.repeat(500))
        expect(asked).toEqual([`mentions:s1:${'x'.repeat(200)}`])
    })

    test('a device revoked while the folder is walked gets no names', async () => {
        const drive = pairAs('drive', 'Phone')
        hold = { release: () => undefined }
        const pending = get('files', drive.cookie, {}, 's1', 'note')
        await expect.poll(() => asked.length).toBe(1)
        devices.revoke(drive.id)
        hold.release()
        const res = await pending
        expect(res.status).toBe(401)
        expect(JSON.stringify(await res.json())).not.toContain('notes.md')
    })
    const plugins = (cookie?: string, query = 'q=ro&trigger=%26', headers: Record<string, string> = {}, id = 's1') =>
        fetch(`${base}/api/phone/chat/${id}/plugin-mentions?${query}`, { headers: { ...(cookie ? { cookie } : {}), ...headers } })
    const triggers = (cookie?: string, headers: Record<string, string> = {}) =>
        fetch(`${base}/api/phone/plugin-triggers`, { headers: { ...(cookie ? { cookie } : {}), ...headers } })

    test('plugin menus: no cookie or revoked 401, another site 403, unknown session 404 — no plugin asked', async () => {
        const gone = pairAs('drive', 'Lost phone')
        devices.revoke(gone.id)
        const drive = pairAs('drive', 'Phone')
        for (const ask of [(c?: string, h?: Record<string, string>) => plugins(c, undefined, h), triggers]) {
            expect((await ask()).status).toBe(401)
            expect((await ask(gone.cookie)).status).toBe(401)
            expect((await ask(drive.cookie, { origin: 'https://evil.example' })).status).toBe(403)
            expect((await ask(drive.cookie, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
        }
        expect((await plugins(drive.cookie, undefined, {}, 'nope')).status).toBe(404)
        expect(asked).toEqual([])
    })

    test('plugin menus on a view-only device: nothing, and no plugin asked', async () => {
        const watch = pairAs('watch', 'Watcher')
        expect(await (await plugins(watch.cookie)).json()).toEqual({ groups: [] })
        expect(await (await triggers(watch.cookie)).json()).toEqual({ triggers: [] })
        expect(asked).toEqual([])
    })

    test('plugin menus on a drive device: the triggers, and the rows of the one asked for, masked', async () => {
        const drive = pairAs('drive', 'Phone')
        expect(await (await triggers(drive.cookie)).json()).toEqual({ triggers: ['&', '%'] })
        expect(await (await plugins(drive.cookie)).json()).toEqual({
            groups: [
                {
                    pluginId: 'todos',
                    title: 'Todos',
                    items: [
                        { id: expect.any(String), label: `Rotate ${MASK}`, detail: `today ${MASK}`, text: `Rotate ${MASK} [standup:0b0f1a2c-1111-4222-8333-944455566677]` },
                        { id: expect.any(String), label: 'Plain', detail: null, text: 'Plain' }
                    ]
                }
            ]
        })
        // without a trigger it is the `@` menu; one no plugin may take is not passed on; a long query is cut
        await plugins(drive.cookie, 'q=')
        expect(await (await plugins(drive.cookie, 'q=ro&trigger=%2F')).json()).toEqual({ groups: [] })
        await plugins(drive.cookie, `q=${'x'.repeat(500)}&trigger=%25`)
        expect(asked).toEqual(['triggers', 'plugins:s1:&:ro', 'plugins:s1:@:', `plugins:s1:%:${'x'.repeat(200)}`])
    })

    test('plugin menus: the title is masked, and rows have ids of their own whatever the plugin called them', async () => {
        const drive = pairAs('drive', 'Phone')
        title = `Of ${FAKE_KEY}`
        rows = [{ id: FAKE_KEY, label: 'First', text: 'one' }, { id: FAKE_KEY, label: 'Second', text: 'two' }, { id: '3', label: 'Third' }, { label: 'Fourth' }]
        const body = await (await plugins(drive.cookie)).text()
        expect(body).not.toContain(FAKE_KEY)
        const [group] = (JSON.parse(body) as { groups: PluginMentionGroup[] }).groups
        expect(group.title).toBe(`Of ${MASK}`)
        expect(group.items.map((item) => item.label)).toEqual(['First', 'Second', 'Third', 'Fourth'])
        expect(new Set(group.items.map((item) => item.id)).size).toBe(4)
    })

    test('plugin menus: a row keeps its id when the rows come back in another order', async () => {
        const drive = pairAs('drive', 'Phone')
        const alpha = { id: 'alpha', label: 'Alpha entry' }
        const beta = { id: 'beta', label: 'Beta entry' }
        const idOf = async (): Promise<Record<string, string>> => {
            const { groups } = (await (await plugins(drive.cookie)).json()) as { groups: PluginMentionGroup[] }
            return Object.fromEntries(groups[0].items.map((item) => [item.label, item.id]))
        }
        rows = [alpha, beta]
        const before = await idOf()
        rows = [beta, alpha]
        expect(await idOf()).toEqual(before)
        expect(before['Alpha entry']).not.toBe(before['Beta entry'])
    })

    test('plugin menus: a field over 8,000 characters is not read — blank stays blank, words are hidden whole', async () => {
        const drive = pairAs('drive', 'Phone')
        const itemsOf = async (given: unknown[]): Promise<PluginMentionGroup['items']> => {
            rows = given
            return ((await (await plugins(drive.cookie)).json()) as { groups: PluginMentionGroup[] }).groups[0].items
        }
        for (const length of [7_999, 8_000, 8_001]) {
            const blank = ' '.repeat(length)
            const words = 'plain words '.repeat(700).slice(0, length)
            // blank labels are no rows: they do not push the real one out
            const kept = await itemsOf([...Array.from({ length: 8 }, () => ({ label: blank })), { label: 'Real', detail: blank, text: blank }])
            expect(kept, `${length} blank`).toEqual([{ id: expect.any(String), label: 'Real', detail: null, text: 'Real' }])
            const [row] = await itemsOf([{ label: words, detail: words, text: words }])
            const shown = (max: number): string => (length > 8_000 ? MASK : words.slice(0, max))
            expect([row.label, row.detail, row.text].map((text) => text!.trim()), `${length} words`).toEqual([120, 120, 300].map((max) => shown(max).trim()))
        }
    })

    test('plugin menus: masked as the plugin wrote it, then put on one line and cut', async () => {
        const drive = pairAs('drive', 'Phone')
        const [head, tail] = [FAKE_KEY.slice(0, 16), FAKE_KEY.slice(16)]
        const overLines = `Key (new)\n${head}\n${tail}\n(end)`
        const longToken = (length: number): string => ['eyJ' + 'fake0fake0', 'Fake1'.repeat(length / 5), 'Fake2Fake3'].join('.')
        const pad = (max: number): string => 'x'.repeat(max - 12) + ' '
        rows = [
            { label: overLines, detail: overLines, text: overLines },
            { label: pad(120) + FAKE_KEY, detail: pad(120) + FAKE_KEY, text: pad(300) + FAKE_KEY },
            { label: 'Two\nplain   lines', text: 'kept\nas one' },
            { label: 'Long', detail: `${' '.repeat(7990)}${FAKE_KEY}`, text: `${'plain words '.repeat(600)}${FAKE_KEY}` },
            { label: 'Longer', detail: longToken(3000), text: longToken(9000) }
        ]
        const body = await (await plugins(drive.cookie)).text()
        for (const part of [head, tail, FAKE_KEY.slice(0, 8), 'Fake1Fake1']) expect(body).not.toContain(part)
        const [first, second, third, fourth, fifth] = (JSON.parse(body) as { groups: PluginMentionGroup[] }).groups[0].items
        for (const shown of [first.label, first.detail, first.text]) expect(shown).toBe(`Key (new) ${MASK} (end)`)
        expect([second.label.length, second.detail?.length, second.text.length].every((length, i) => length! <= [120, 120, 300][i])).toBe(true)
        expect(third).toEqual({ id: expect.any(String), label: 'Two plain lines', detail: null, text: 'kept as one' })
        expect(fourth.detail).toBe(MASK)
        expect(fourth.text).toBe('plain words '.repeat(25).trim())
        expect([fifth.detail, fifth.text]).toEqual([MASK, MASK])
    })

    test('a session closed while a plugin answers is answered as one that never was', async () => {
        const drive = pairAs('drive', 'Phone')
        const never = await plugins(drive.cookie, undefined, {}, 'nope')
        hold = { release: () => undefined }
        const pending = plugins(drive.cookie)
        await expect.poll(() => asked.length).toBe(1)
        openSessions.delete('s1')
        hold.release()
        const res = await pending
        expect(res.status).toBe(never.status)
        expect(await res.json()).toEqual(await never.json())
    })

    test('a device revoked while a plugin answers gets no rows', async () => {
        const drive = pairAs('drive', 'Phone')
        hold = { release: () => undefined }
        const pending = plugins(drive.cookie)
        await expect.poll(() => asked.length).toBe(1)
        devices.revoke(drive.id)
        hold.release()
        const res = await pending
        expect(res.status).toBe(401)
        expect(JSON.stringify(await res.json())).not.toContain('Plain')
    })
})
