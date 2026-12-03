import { test, expect } from '@playwright/test'
import { createHash } from 'crypto'
import { EventEmitter } from 'events'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import { memoRevision, phoneMemoView, restorePhoneMemo } from '../../src/main/phone/phoneMemo'
import { MASK, maskSecretLines } from '../../src/main/maskSecrets'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { judgeMemoPull, memoWriteSurvives, type MemoPullState } from '../../src/renderer/src/phone/PhoneMemoPanel'
import { PHONE_MEMO_MAX_PAGE_CHARS, PHONE_MEMO_MAX_PAGES, type PhoneMemoResponse, type PhoneMemoWriteResult } from '../../src/shared/phone'

/**
 * T255 — the phone writes the memo (decision 0009 amendment 2026-12-02), unit: a real PhoneServer with
 * devices paired in a temp folder, and the store as an array in the test.
 *
 *  GET /api/phone/memo/<id> masks each line (as before) and adds `hidden` (which pages hide a secret) and
 *  `revision` (a keyed hash — not the plain SHA-256 of the pages, which a phone could test short secrets against).
 *  POST /api/phone/memo/<id> `{ pages, revision }`: view-only 403, no cookie or revoked 401 (also when the
 *  device is revoked while the body is still arriving), another site's Origin 403, bad bodies 400, past the
 *  bounds 413, a stale revision 409 `memo_changed` with the pad as it is now, a changed masked line 409
 *  `hidden_text` — none of these write. A good write is stored once, logged once without its text, and the
 *  Mac's text behind every mask survives: a hidden page the phone did not touch, after a page before it was
 *  deleted, and a `~/…` line back to the home folder.
 *
 *  r2 — the open pad follows the Mac (`judgeMemoPull`): a read that left before a save came back is dropped
 *  (taken, it puts the old version back and the next save is refused for nothing), the same pages under a
 *  new version only take the version, text the Mac does not have brings the band instead of being replaced,
 *  a Mac save over the phone's last one (the Mac's pad mid-typing) brings the band, an edit on top of it does not.
 */

const HOME = '/Users/t255person'
// built at run time: the secret scan reads test files too
const KEY = ['sk', 'ant', 'api03', 'T255memoKEYabcdefghijklmnopqrstuvwxyz0123456789'].join('-')
const SECRET_LINE = `ANTHROPIC_API_KEY=${KEY}`
const maskLine = (line: string): string => maskSecretLines([line], { homeDir: HOME, username: 't255person' }).lines[0] ?? ''
// as phoneSetup wires it: a page's lines masked together, so a private key's body goes with its BEGIN line
const maskLines = (lines: string[]): string[] => maskSecretLines(lines, { homeDir: HOME, username: 't255person', joinLines: false }).lines
const mask = { line: maskLine, lines: maskLines }
const PEM_BODY = ['MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', 'T255pemBODYline2abcdefghijkl'].join('\n')
const PEM = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + `\n${PEM_BODY}\n` + ['-----END', 'PRIVATE KEY-----'].join(' ')

test.describe('T255 phoneMemo: the view and the rebuild', () => {
    test('the view masks lines, marks the secret page only, and keys its revision', () => {
        const pages = ['plain notes', `keys\n${SECRET_LINE}`, `path ${HOME}/work/x.md`]
        const view = phoneMemoView(pages, mask)
        expect(view.pages[0]).toBe('plain notes')
        expect(view.pages[1]).toBe(`keys\nANTHROPIC_API_KEY=${MASK}`)
        expect(view.pages[1]).not.toContain(KEY)
        expect(view.pages[2]).toBe('path ~/work/x.md')
        // a path is not a secret: that page stays editable
        expect(view.hidden).toEqual([false, true, false])
        // the revision follows the pad, and is not the bare hash of what it holds
        expect(view.revision).toBe(memoRevision(pages))
        expect(memoRevision([...pages.slice(0, 2), 'other'])).not.toBe(view.revision)
        const bare = createHash('sha256').update(JSON.stringify(pages)).digest('hex')
        expect(bare.startsWith(view.revision)).toBe(false)
    })

    test('a page shown and sent back unchanged is the Mac’s page again, also after a page before it was deleted', () => {
        const current = ['first', `keys\n${SECRET_LINE}`, 'third']
        const shown = phoneMemoView(current, mask).pages
        // page 1 deleted on the phone, the third edited: the secret page moved up one place
        const restored = restorePhoneMemo(current, [shown[1], 'third, edited'], mask)
        expect(restored).toEqual({ ok: true, pages: [`keys\n${SECRET_LINE}`, 'third, edited'] })
        // a new page added after it
        expect(restorePhoneMemo(current, [...shown, 'new page'], mask)).toEqual({ ok: true, pages: [...current, 'new page'] })
    })

    test('a path line left as shown comes back; an edited one keeps its ~; a literal ~ stays ~', () => {
        const current = [`todo\nopen ${HOME}/work/plan.md`]
        const shown = phoneMemoView(current, mask).pages[0]
        expect(shown).toBe('todo\nopen ~/work/plan.md')
        const lines = shown.split('\n')
        // the phone edits the first line: the path line it left alone is the Mac's again
        expect(restorePhoneMemo(current, [['todo — done', lines[1]].join('\n')], mask)).toEqual({ ok: true, pages: [`todo — done\nopen ${HOME}/work/plan.md`] })
        // the line it edited is stored as typed, `~` and all
        expect(restorePhoneMemo(current, [['todo', `${lines[1]} (v2)`].join('\n')], mask)).toEqual({ ok: true, pages: ['todo\nopen ~/work/plan.md (v2)'] })
        // a new `~/…` path the person typed is kept as typed
        expect(restorePhoneMemo(['a'], ['see ~/notes.md'], mask)).toEqual({ ok: true, pages: ['see ~/notes.md'] })
        // the Mac wrote `~/x.md` itself on this page; another page has the full path that masks the same: not swapped
        const both = [`see ${HOME}/x.md`, 'see ~/x.md\nmore']
        const view = phoneMemoView(both, mask).pages
        expect(restorePhoneMemo(both, [view[0], 'see ~/x.md\nmore, edited'], mask)).toEqual({ ok: true, pages: [`see ${HOME}/x.md`, 'see ~/x.md\nmore, edited'] })
        // «[REDACTED]» the Mac's own text holds is not taken for a mask
        expect(restorePhoneMemo([`note ${MASK} here`, 'b'], [`note ${MASK} here`, 'b2'], mask)).toEqual({ ok: true, pages: [`note ${MASK} here`, 'b2'] })
    })

    test('no secret comes back line by line: a changed page holding the mask is refused', () => {
        const current = [`todo\n${SECRET_LINE}`, 'plain']
        const shown = phoneMemoView(current, mask).pages
        const lines = shown[0].split('\n')
        // the hidden page edited (the panel does not allow it; the server refuses it too)
        expect(restorePhoneMemo(current, [['todo — done', lines[1]].join('\n'), shown[1]], mask)).toEqual({ ok: false })
        expect(restorePhoneMemo(current, [[lines[0], `${lines[1]} (old)`].join('\n'), shown[1]], mask)).toEqual({ ok: false })
        // the masked line typed on another page is not swapped for the key from the hidden page
        expect(restorePhoneMemo(current, [shown[0], `plain\n${lines[1]}`], mask)).toEqual({ ok: false })
    })

    test('a private key is masked whole, BEGIN to END, and its page is read-only', () => {
        const current = ['intro', `key below\n${PEM}\nafter`]
        const view = phoneMemoView(current, mask)
        expect(view.pages[1]).not.toContain('T255pemBODYline2')
        expect(view.pages[1]).not.toContain('MIIEvQIBADAN')
        expect(view.pages[1].split('\n')).toHaveLength(current[1].split('\n').length)
        expect(view.hidden).toEqual([false, true])
        // left as shown, it is the Mac's page again; the other page edited around it
        expect(restorePhoneMemo(current, [view.pages[0] + ' more', view.pages[1]], mask)).toEqual({ ok: true, pages: ['intro more', current[1]] })
    })

    test('a secret typed on the phone and typed on further saves both times', () => {
        // the first save stores what the phone typed; the phone holds it as typed, not masked
        const first = restorePhoneMemo([''], ['password=hun'], mask)
        expect(first).toEqual({ ok: true, pages: ['password=hun'] })
        const second = restorePhoneMemo(['password=hun'], ['password=hunter2'], mask)
        expect(second).toEqual({ ok: true, pages: ['password=hunter2'] })
    })
})

test.describe('T255 phone server: POST /api/phone/memo/<id>', () => {
    let server: PhoneServer
    let base = ''
    let devices: PhoneDevices
    let store: string[] = []
    const writes: string[][] = []
    const logged: Array<[string, string]> = []
    const pairAs = (role: 'drive' | 'watch', label: string): { cookie: string; id: string } => {
        const { code } = devices.startPairing(role)
        const paired = devices.pair(code, label)
        if ('error' in paired) throw new Error(paired.error)
        return { cookie: `climanager_phone=${paired.token}`, id: paired.device.id }
    }
    const read = async (cookie: string, id = 's1'): Promise<PhoneMemoResponse> => {
        const res = await fetch(`${base}/api/phone/memo/${id}`, { headers: { cookie } })
        expect(res.status).toBe(200)
        return (await res.json()) as PhoneMemoResponse
    }
    const write = (body: unknown, cookie?: string, id = 's1', origin = base) =>
        fetch(`${base}/api/phone/memo/${id}`, {
            method: 'POST',
            headers: { ...(cookie ? { cookie } : {}), origin, 'content-type': 'application/json' },
            body: typeof body === 'string' ? body : JSON.stringify(body)
        })

    test.beforeAll(async () => {
        const data = fs.mkdtempSync(path.join(os.tmpdir(), 't255-server-'))
        devices = new PhoneDevices(path.join(data, 'devices.json'))
        server = new PhoneServer({
            devices,
            push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined } as never,
            tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null } as never,
            staticDir: data,
            onStateChange: () => undefined,
            statusPoller: { start: () => undefined, stop: () => undefined },
            listSessions: () => ({ sessions: [] }) as never,
            sessionExists: (id: string) => id === 's1',
            conversation: {} as never,
            saveAttachment: () => ({ status: 'attached', path: '/tmp/x' }) as never,
            maskLine,
            maskLines,
            recordPhoneInput: (id: string, detail: string) => logged.push([id, detail]),
            terminals: {} as never,
            subscribeConversation: () => () => undefined,
            readMemo: (id: string) => (id === 's1' ? [...store] : null),
            writeMemo: (id: string, pages: string[]) => {
                if (id !== 's1') return false
                store = [...pages]
                writes.push([...pages])
                return true
            }
        } as never)
        const state = await server.apply({ enabled: true, port: 0 } as never)
        base = `http://127.0.0.1:${state.port}`
    })
    test.afterAll(() => server.stop())
    test.beforeEach(() => {
        store = ['first page', `keys\n${SECRET_LINE}`, `path ${HOME}/work/x.md`]
        writes.length = 0
        logged.length = 0
    })

    test('who may write: view-only 403, no cookie or revoked 401, another site 403, unknown 404 — nothing written', async () => {
        const watch = pairAs('watch', 'Watcher')
        const shown = await read(watch.cookie)
        expect(shown.hidden).toEqual([false, true, false])
        expect(JSON.stringify(shown)).not.toContain(KEY)
        const body = { pages: ['changed', ...shown.pages.slice(1)], revision: shown.revision }
        const watchRes = await write(body, watch.cookie)
        expect(watchRes.status).toBe(403)
        expect(((await watchRes.json()) as { error: string }).error).toBe('view_only')

        expect((await write(body)).status).toBe(401)
        const gone = pairAs('drive', 'Lost phone')
        devices.revoke(gone.id)
        expect((await write(body, gone.cookie)).status).toBe(401)

        const drive = pairAs('drive', 'Phone')
        expect((await write(body, drive.cookie, 'nope')).status).toBe(404)
        expect((await write(body, drive.cookie, '%E0%A4')).status).toBe(404)
        expect((await write(body, drive.cookie, 's1', 'https://evil.example')).status).toBe(403)
        expect(writes).toEqual([])
        expect(logged).toEqual([])
    })

    test('bad bodies 400 and past the bounds 413 — nothing written', async () => {
        const drive = pairAs('drive', 'Phone')
        const { revision } = await read(drive.cookie)
        for (const bad of ['not json', '[]', { pages: [], revision }, { pages: ['a'] }, { pages: ['a', 3], revision }, { pages: 'a', revision }]) {
            const res = await write(bad, drive.cookie)
            expect(res.status, JSON.stringify(bad)).toBe(400)
        }
        const tooMany = await write({ pages: Array.from({ length: PHONE_MEMO_MAX_PAGES + 1 }, () => 'x'), revision }, drive.cookie)
        expect(tooMany.status).toBe(413)
        const tooLong = await write({ pages: ['x'.repeat(PHONE_MEMO_MAX_PAGE_CHARS + 1)], revision }, drive.cookie)
        expect(tooLong.status).toBe(413)
        // past the whole body's limit: refused before it is read as JSON
        const huge = await write(JSON.stringify({ pages: ['y'.repeat(3 * 1024 * 1024)], revision }), drive.cookie)
        expect(huge.status).toBe(413)
        // the bounds themselves are fine
        const atBounds = await write({ pages: ['x'.repeat(PHONE_MEMO_MAX_PAGE_CHARS)], revision }, drive.cookie)
        expect(atBounds.status).toBe(200)
        expect(writes.length).toBe(1)
    })

    test('a write keeps the Mac’s secret and path under the mask, is stored and logged once without its text', async () => {
        const drive = pairAs('drive', 'Phone')
        const shown = await read(drive.cookie)
        // page 1 deleted, page 3 edited — the hidden page shifts to the first place
        const res = await write({ pages: [shown.pages[1], `${shown.pages[2]}\nand one more line`], revision: shown.revision }, drive.cookie)
        expect(res.status).toBe(200)
        const reply = (await res.json()) as PhoneMemoWriteResult
        expect(reply.status).toBe('saved')
        expect(store).toEqual([`keys\n${SECRET_LINE}`, `path ${HOME}/work/x.md\nand one more line`])
        expect(writes.length).toBe(1)
        expect(logged).toEqual([['s1', 'edited the memo']])
        // the new revision is the next write's base
        if (reply.status !== 'saved') throw new Error('not saved')
        expect(reply.revision).toBe(memoRevision(store))
        const again = await write({ pages: [shown.pages[1], 'second edit'], revision: reply.revision }, drive.cookie)
        expect(again.status).toBe(200)
        expect(store).toEqual([`keys\n${SECRET_LINE}`, 'second edit'])
        // sending what is already there writes nothing and logs nothing
        const now = await read(drive.cookie)
        const same = await write({ pages: now.pages, revision: now.revision }, drive.cookie)
        expect(same.status).toBe(200)
        expect(writes.length).toBe(2)
        expect(logged.length).toBe(2)
    })

    test('a pad changed on the Mac since it was read: 409 memo_changed with the pad as it is now, nothing written', async () => {
        const drive = pairAs('drive', 'Phone')
        const shown = await read(drive.cookie)
        // the Mac's pad saves meanwhile
        store = ['typed on the Mac', ...store.slice(1)]
        const res = await write({ pages: ['typed on the phone', ...shown.pages.slice(1)], revision: shown.revision }, drive.cookie)
        expect(res.status).toBe(409)
        const reply = (await res.json()) as PhoneMemoWriteResult
        expect(reply.status).toBe('memo_changed')
        if (reply.status !== 'memo_changed') throw new Error('no conflict')
        expect(reply.pages[0]).toBe('typed on the Mac')
        expect(JSON.stringify(reply)).not.toContain(KEY)
        expect(reply.hidden).toEqual([false, true, false])
        expect(writes).toEqual([])
        // Keep mine: the same pages again on the new revision
        const kept = await write({ pages: ['typed on the phone', ...reply.pages.slice(1)], revision: reply.revision }, drive.cookie)
        expect(kept.status).toBe(200)
        expect(store).toEqual(['typed on the phone', `keys\n${SECRET_LINE}`, `path ${HOME}/work/x.md`])
    })

    test('a masked line changed: 409 hidden_text, the secret page as it was', async () => {
        const drive = pairAs('drive', 'Phone')
        const shown = await read(drive.cookie)
        const res = await write({ pages: [shown.pages[0], `${shown.pages[1]} (rotated)`, shown.pages[2]], revision: shown.revision }, drive.cookie)
        expect(res.status).toBe(409)
        expect(((await res.json()) as PhoneMemoWriteResult).status).toBe('hidden_text')
        expect(writes).toEqual([])
        expect(store[1]).toBe(`keys\n${SECRET_LINE}`)
    })

    test('a device disconnected while its write is still sending the body writes nothing (401)', async () => {
        const device = pairAs('drive', 'Slow phone')
        const shown = await read(device.cookie)
        const port = Number(new URL(base).port)
        const body = JSON.stringify({ pages: ['written slowly', ...shown.pages.slice(1)], revision: shown.revision })
        const result = await new Promise<{ status: number }>((resolve, reject) => {
            const req = http.request(
                { host: '127.0.0.1', port, path: '/api/phone/memo/s1', method: 'POST', headers: { cookie: device.cookie, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), origin: base } },
                (res) => {
                    res.resume()
                    res.on('end', () => resolve({ status: res.statusCode ?? 0 }))
                }
            )
            req.on('error', reject)
            const half = Math.floor(body.length / 2)
            req.write(body.slice(0, half))
            setTimeout(() => {
                devices.revoke(device.id)
                setTimeout(() => req.end(body.slice(half)), 100)
            }, 200)
        })
        expect(result.status).toBe(401)
        expect(writes).toEqual([])
    })
})

test('T255 ControlApiService.setSessionMemo stores the Mac pad’s shape and tells the window, without an AI mark', () => {
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'w1', name: 'W1', path: '/work/w1', sessions: [{ id: 's1', name: 'One', cwd: '/work/w1', memo: 'old', memoPages: ['old two'] }] }]
    }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
    const sent: Array<[string, unknown]> = []
    const quiet = new Proxy({}, { get: () => () => false })
    const service = new ControlApiService({
        store,
        terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
        mirror: new Proxy({ lastOutputAt: () => 0 }, { get: (target, key) => (key in target ? (target as Record<string | symbol, unknown>)[key] : () => false) }),
        broadcast: (channel: string, payload: unknown) => sent.push([channel, payload]),
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists: quiet
    } as unknown as ControlApiDeps)
    const session = () => (data.workspaces as Array<{ sessions: Array<Record<string, unknown>> }>)[0].sessions[0]

    expect(service.setSessionMemo('s1', ['one', 'two', 'three'])).toBe(true)
    expect(session().memo).toBe('one')
    expect(session().memoPages).toEqual(['two', 'three'])
    expect(session().aiControl).toBeUndefined()
    expect(sent).toHaveLength(1)
    const event = sent[0][1] as { type: string; sessionId: string; memoWritten?: boolean; session?: { memo?: string; memoPages?: string[] } }
    expect(event).toMatchObject({ type: 'updated', sessionId: 's1', memoWritten: true })
    expect(event.session?.memoPages).toEqual(['two', 'three'])

    // one page left: memoPages goes, as the Mac's own pad stores it
    expect(service.setSessionMemo('s1', ['only'])).toBe(true)
    expect(session().memo).toBe('only')
    expect('memoPages' in session()).toBe(false)
    expect(service.setSessionMemo('nope', ['x'])).toBe(false)
    expect(sent).toHaveLength(2)
})

test.describe('T255 r2 judgeMemoPull: what a read of the Mac\'s pad does to the open panel', () => {
    const pad = (pages: string[], revision: string): PhoneMemoResponse => ({ pages, hidden: pages.map(() => false), revision })
    const at = (over: Partial<MemoPullState> = {}): MemoPullState => ({
        generationAtStart: 3,
        generation: 3,
        saving: false,
        conflictShown: false,
        knownRevision: 'r1',
        saved: JSON.stringify(['Plan']),
        shown: JSON.stringify(['Plan']),
        lastWrite: null,
        composing: false,
        focused: false,
        ...over
    })

    test('a read that left before a save came back is dropped — no old version, no false 409', () => {
        // the panel's own sequence: a read leaves (generation 3), a save goes out and lands with r2 (generation 4),
        // then the read arrives carrying r1 and the text from before the save
        const late = pad(['Plan'], 'r1-old')
        const after = at({ generation: 4, knownRevision: 'r2', saved: JSON.stringify(['Plan, from the phone']), shown: JSON.stringify(['Plan, from the phone']) })
        expect(judgeMemoPull(after, late)).toBe('ignore')
        // arriving while the save is still on its way
        expect(judgeMemoPull(at({ saving: true }), pad(['Mac text'], 'r9'))).toBe('ignore')
        // the band up: nothing until the person chooses
        expect(judgeMemoPull(at({ conflictShown: true }), pad(['Mac text'], 'r9'))).toBe('ignore')
    })

    test('the same version does nothing; the same pages under a new version take only the version', () => {
        expect(judgeMemoPull(at(), pad(['Plan'], 'r1'))).toBe('ignore')
        // the Mac restarted (its revision key is per run), or wrote the same text: no band, no redraw
        expect(judgeMemoPull(at(), pad(['Plan'], 'r1-after-restart'))).toBe('adopt-revision')
        // an empty pad reads as one empty page, as the panel holds it
        expect(judgeMemoPull(at({ saved: JSON.stringify(['']), shown: JSON.stringify(['']) }), pad([], 'r5'))).toBe('adopt-revision')
        // a save that reached the Mac but whose answer was lost: the Mac holds what is on screen — no band
        const lost = at({ shown: JSON.stringify(['Plan, sent while the phone locked']) })
        expect(judgeMemoPull(lost, pad(['Plan, sent while the phone locked'], 'r2'))).toBe('adopt-revision')
    })

    test('a Mac edit shows: applied when nothing is pending, deferred while the page is typed in or composing', () => {
        expect(judgeMemoPull(at(), pad(['Plan — from the Mac'], 'r2'))).toBe('apply')
        // the textarea focused, nothing changed: waits for the person to leave the page
        expect(judgeMemoPull(at({ focused: true }), pad(['Plan — from the Mac'], 'r2'))).toBe('ignore')
        // a Korean syllable half-composed: not settled, nothing swapped
        expect(judgeMemoPull(at({ composing: true, shown: JSON.stringify(['Plan 한']) }), pad(['Plan — from the Mac'], 'r2'))).toBe('ignore')
    })

    test('text the Mac does not have is never replaced: the band, as a refused save brings it', () => {
        const typing = at({ shown: JSON.stringify(['Plan, typed on the phone']), focused: true })
        expect(judgeMemoPull(typing, pad(['Plan — from the Mac'], 'r2'))).toBe('conflict')
    })

    test('a Mac save over the phone\'s last one brings the band; an edit on top of it does not', () => {
        const base = ['Plan']
        const mine = ['Plan\nfrom the phone']
        const afterSave = at({ knownRevision: 'r2', saved: JSON.stringify(mine), shown: JSON.stringify(mine), lastWrite: { base, mine } })
        // the Mac's pad was mid-typing when the phone's write came: its own save is made on the old pad
        expect(judgeMemoPull(afterSave, pad(['PlanZZZ'], 'r3'))).toBe('conflict')
        // the Mac's pad took the phone's text and typed on: it shows
        expect(judgeMemoPull(afterSave, pad(['Plan\nfrom the phone\nand the Mac'], 'r3'))).toBe('apply')
        expect(memoWriteSurvives({ base, mine }, ['Top line\nPlan\nfrom the phone'])).toBe(true)
        // a deletion survives when the deleted stretch is gone, not when the Mac saved the old text
        const cut = { base: ['keep this, drop that, keep the end'], mine: ['keep this, keep the end'] }
        expect(memoWriteSurvives(cut, ['keep this, keep the end!'])).toBe(true)
        expect(memoWriteSurvives(cut, ['keep this, drop that, keep the end?'])).toBe(false)
        // a one-character fix is looked for with what stands around it, not anywhere on the page
        const fix = { base: ['count: 3 items'], mine: ['count: 4 items'] }
        expect(memoWriteSurvives(fix, ['count: 3 items, 4 boxes'])).toBe(false)
        expect(memoWriteSurvives(fix, ['count: 4 items, and boxes'])).toBe(true)
        // a page added on the phone: the Mac's pad still has as many pages
        const added = { base: ['one'], mine: ['one', 'two'] }
        expect(memoWriteSurvives(added, ['one', 'two, and more'])).toBe(true)
        expect(memoWriteSurvives(added, ['one!'])).toBe(false)
    })
})
