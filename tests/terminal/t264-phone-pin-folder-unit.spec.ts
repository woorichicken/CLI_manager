import { test, expect } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PhoneServer } from '../../src/main/phone/PhoneServer'

/**
 * T264 — phone gap (decision 0009 amendment 2026-12-03, the person: 「나머지는 맥북이랑 동기화 된다고 보면 되고,
 * 추천대로」): the row ⋯ pins a session and moves it between the Mac's session folders.
 *
 * A real PhoneServer, devices paired in a temp folder:
 *  POST /api/phone/pin/<id> `{ pinned }` and POST /api/phone/folder/<id> `{ folderId }` — a view-only device 403,
 *  no cookie or a revoked device 401, another site's page 403, an unknown or broken id 404, a folder the Mac does not
 *  have 404 (the phone never makes one), a bad body 400 — none of them reach the Mac. A drive device 200, once, a set
 *  (never a toggle). A device disconnected while the body is on its way changes nothing (401). Without the Mac's
 *  side (an older main), no route (404).
 */

const FOLDERS = new Set(['fa', 'fb'])

test.describe('T264 phone server: pin and session folder routes', () => {
    let server: PhoneServer
    let bare: PhoneServer
    let base = ''
    let bareBase = ''
    let devices: PhoneDevices
    const pins: Array<[string, boolean]> = []
    const moves: Array<[string, string | null]> = []
    const recorded: Array<[string, string]> = []
    const pairAs = (role: 'drive' | 'watch', label: string): { cookie: string; id: string } => {
        const { code } = devices.startPairing(role)
        const paired = devices.pair(code, label)
        if ('error' in paired) throw new Error(paired.error)
        return { cookie: `climanager_phone=${paired.token}`, id: paired.device.id }
    }
    const post = (at: string, route: string, id: string, body: unknown, cookie?: string, origin = at) =>
        fetch(`${at}/api/phone/${route}/${id}`, {
            method: 'POST',
            headers: { ...(cookie ? { cookie } : {}), origin, 'content-type': 'application/json' },
            body: typeof body === 'string' ? body : JSON.stringify(body)
        })
    const errorOf = async (res: Response): Promise<string> => ((await res.json()) as { error: string }).error

    const serverDeps = (data: string, withRoutes: boolean) =>
        ({
            devices,
            push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined },
            tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null },
            staticDir: data,
            onStateChange: () => undefined,
            statusPoller: { start: () => undefined, stop: () => undefined },
            listSessions: () => ({ sessions: [], sessionFolders: [] }),
            sessionExists: (id: string) => id === 's1',
            conversation: {},
            saveAttachment: () => ({ status: 'attached', path: '/tmp/x' }),
            maskLine: (text: string) => text,
            recordPhoneInput: (id: string, detail: string) => recorded.push([id, detail]),
            terminals: {},
            subscribeConversation: () => () => undefined,
            ...(withRoutes
                ? {
                      pinSession: (id: string, pinned: boolean) => {
                          if (id !== 's1') return false
                          pins.push([id, pinned])
                          return true
                      },
                      moveSessionToFolder: (id: string, folderId: string | null) => {
                          if (id !== 's1') return 'unknown_session'
                          if (folderId !== null && !FOLDERS.has(folderId)) return 'unknown_folder'
                          moves.push([id, folderId])
                          return 'moved'
                      }
                  }
                : {})
        }) as never

    test.beforeAll(async () => {
        const data = fs.mkdtempSync(path.join(os.tmpdir(), 't264-server-'))
        devices = new PhoneDevices(path.join(data, 'devices.json'))
        server = new PhoneServer(serverDeps(data, true))
        base = `http://127.0.0.1:${(await server.apply({ enabled: true, port: 0 } as never)).port}`
        bare = new PhoneServer(serverDeps(data, false))
        bareBase = `http://127.0.0.1:${(await bare.apply({ enabled: true, port: 0 } as never)).port}`
    })
    test.afterAll(() => {
        server.stop()
        bare.stop()
    })

    test('pin: who may, what is refused, and a drive device sets it once', async () => {
        const watch = pairAs('watch', 'Watcher')
        const watchRes = await post(base, 'pin', 's1', { pinned: true }, watch.cookie)
        expect(watchRes.status).toBe(403)
        expect(await errorOf(watchRes)).toBe('view_only')

        expect((await post(base, 'pin', 's1', { pinned: true })).status).toBe(401)
        const gone = pairAs('drive', 'Lost phone')
        devices.revoke(gone.id)
        expect((await post(base, 'pin', 's1', { pinned: true }, gone.cookie)).status).toBe(401)

        const drive = pairAs('drive', 'Phone')
        expect((await post(base, 'pin', 's1', { pinned: true }, drive.cookie, 'https://evil.example')).status).toBe(403)
        const unknown = await post(base, 'pin', 'nope', { pinned: true }, drive.cookie)
        expect(unknown.status).toBe(404)
        expect(await errorOf(unknown)).toBe('unknown_session')
        expect((await post(base, 'pin', '%E0%A4', { pinned: true }, drive.cookie)).status).toBe(404)
        // a set, not a toggle: what to set must be said
        for (const body of [{}, { pinned: 'yes' }, { pinned: 1 }, { pinned: null }, 'not json']) {
            const bad = await post(base, 'pin', 's1', body, drive.cookie)
            expect(bad.status, JSON.stringify(body)).toBe(400)
            expect(await errorOf(bad)).toBe('bad_request')
        }
        expect(pins).toEqual([])

        const on = await post(base, 'pin', 's1', { pinned: true }, drive.cookie)
        expect(on.status).toBe(200)
        expect(await on.json()).toEqual({ pinned: true })
        // the same again stays pinned (two taps on a stale row do not undo each other)
        expect((await post(base, 'pin', 's1', { pinned: true }, drive.cookie)).status).toBe(200)
        const off = await post(base, 'pin', 's1', { pinned: false }, drive.cookie)
        expect(await off.json()).toEqual({ pinned: false })
        expect(pins).toEqual([['s1', true], ['s1', true], ['s1', false]])
        // the event log says what the phone did, never more
        expect(recorded.filter(([, detail]) => /pinned/.test(detail))).toEqual([
            ['s1', 'pinned the session'],
            ['s1', 'pinned the session'],
            ['s1', 'unpinned the session']
        ])
    })

    test('folder: who may, a folder the Mac does not have, a bad body, and a drive device moves it in and out', async () => {
        const watch = pairAs('watch', 'Watcher 2')
        const watchRes = await post(base, 'folder', 's1', { folderId: 'fa' }, watch.cookie)
        expect(watchRes.status).toBe(403)
        expect(await errorOf(watchRes)).toBe('view_only')
        expect((await post(base, 'folder', 's1', { folderId: 'fa' })).status).toBe(401)
        const gone = pairAs('drive', 'Lost phone 2')
        devices.revoke(gone.id)
        expect((await post(base, 'folder', 's1', { folderId: 'fa' }, gone.cookie)).status).toBe(401)

        const drive = pairAs('drive', 'Phone 2')
        expect((await post(base, 'folder', 's1', { folderId: 'fa' }, drive.cookie, 'https://evil.example')).status).toBe(403)
        const noSession = await post(base, 'folder', 'nope', { folderId: 'fa' }, drive.cookie)
        expect(noSession.status).toBe(404)
        expect(await errorOf(noSession)).toBe('unknown_session')
        expect((await post(base, 'folder', '%E0%A4', { folderId: 'fa' }, drive.cookie)).status).toBe(404)
        // a name, or an id the Mac has not: never made here
        for (const folderId of ['zz', 'Alpha']) {
            const noFolder = await post(base, 'folder', 's1', { folderId }, drive.cookie)
            expect(noFolder.status, folderId).toBe(404)
            expect(await errorOf(noFolder)).toBe('unknown_folder')
        }
        for (const body of [{}, { folderId: '' }, { folderId: 7 }, { folderId: ['fa'] }, 'not json']) {
            const bad = await post(base, 'folder', 's1', body, drive.cookie)
            expect(bad.status, JSON.stringify(body)).toBe(400)
            expect(await errorOf(bad)).toBe('bad_request')
        }
        expect(moves).toEqual([])

        const into = await post(base, 'folder', 's1', { folderId: 'fb' }, drive.cookie)
        expect(into.status).toBe(200)
        expect(await into.json()).toEqual({ sessionFolderId: 'fb' })
        const out = await post(base, 'folder', 's1', { folderId: null }, drive.cookie)
        expect(out.status).toBe(200)
        expect(await out.json()).toEqual({ sessionFolderId: null })
        expect(moves).toEqual([['s1', 'fb'], ['s1', null]])
        expect(recorded.filter(([, detail]) => /folder/.test(detail))).toEqual([
            ['s1', 'moved the session to a folder'],
            ['s1', 'took the session out of its folder']
        ])
    })

    test('a device disconnected while its body is on its way pins and moves nothing (401)', async () => {
        const port = Number(new URL(base).port)
        const send = (route: string, payload: object): Promise<number> => {
            const device = pairAs('drive', `Slow ${route}`)
            const body = JSON.stringify({ ...payload, pad: 'x'.repeat(64) })
            return new Promise((resolve, reject) => {
                const req = http.request(
                    { host: '127.0.0.1', port, path: `/api/phone/${route}/s1`, method: 'POST', headers: { cookie: device.cookie, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), origin: base } },
                    (res) => {
                        res.resume()
                        res.on('end', () => resolve(res.statusCode ?? 0))
                    }
                )
                req.on('error', reject)
                const half = Math.floor(body.length / 2)
                req.write(body.slice(0, half))
                // the headers were judged when they arrived; the revoke comes while the rest is on its way
                setTimeout(() => {
                    devices.revoke(device.id)
                    setTimeout(() => req.end(body.slice(half)), 100)
                }, 200)
            })
        }
        const pinsBefore = pins.length
        const movesBefore = moves.length
        expect(await send('pin', { pinned: true })).toBe(401)
        expect(await send('folder', { folderId: 'fa' })).toBe(401)
        expect(pins.length).toBe(pinsBefore)
        expect(moves.length).toBe(movesBefore)
    })

    test('an older main without the Mac side: no route', async () => {
        const drive = pairAs('drive', 'Phone 3')
        expect((await post(bareBase, 'pin', 's1', { pinned: true }, drive.cookie)).status).toBe(404)
        expect((await post(bareBase, 'folder', 's1', { folderId: 'fa' }, drive.cookie)).status).toBe(404)
    })
})
