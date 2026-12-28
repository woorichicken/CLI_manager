import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import http from 'http'
import { RemoteFiles } from '../../src/main/RemoteFiles'
import { mentionedPaths } from '../../src/renderer/src/components/ChatView/chatMentions'
import type { RemoteTarget } from '../../src/shared/remoteSession'
import { sandbox } from './fixtures/fake-ssh-host'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { maskSecretLines } from '../../src/main/maskSecrets'
import { PHONE_DOC_SANDBOX } from '../../src/shared/phone'
import { PHONE_DOC_BRIDGE } from '../../src/main/phone/phoneDocBridge'

const route = '/api/phone/remote-file'
const host = 'private-test-host'
const html = '<!doctype html><title>Review</title><img src="side.png">'
const words = 'hello\npassword=example-only\nbye'

async function harness(reader?: RemoteFiles) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't1797-'))
    const devices = new PhoneDevices(path.join(home, 'devices.json'))
    const pair = (role: 'drive' | 'watch') => {
        const result = devices.pair(devices.startPairing(role).code, 'Phone')
        if ('error' in result) throw new Error(result.error)
        return { cookie: 'climanager_phone=' + result.token, id: result.device.id }
    }
    const logged: string[] = []
    const calls: { id: string; raw: string; signal: AbortSignal }[] = []
    const state = { cwd: '~/proj' as string | undefined, hostOwned: false, live: true, named: true, reads: 0, host, pause: Promise.resolve() }
    const server = new PhoneServer({
        devices,
        push: { forgetOwner() {}, publicKey: () => 'test', keysProblem: () => null, count: () => 0, onStatus() {} } as never,
        tailscale: { read: async () => ({ owner: 'test@example.org' }), peek: () => null } as never,
        staticDir: home, onStateChange() {}, statusPoller: { start() {}, stop() {} },
        listSessions: () => ({ sessions: [{ id: 's1', name: 'Walk', agent: 'claude' }] }) as never,
        sessionExists: (id) => state.live && id === 's1',
        conversation: { mentionedPaths: async () => ({ paths: new Set() }) } as never,
        saveAttachment: () => ({ status: 'rejected' }) as never,
        maskLine: (text) => text, recordPhoneInput() {}, terminals: {} as never, subscribeConversation: () => () => undefined,
        files: {
            home, maskLines: (lines) => maskSecretLines(lines, { joinLines: false }),
            record: (_id, detail) => logged.push(detail)
        },
        remoteFiles: reader ?? {
            session: (id) => id === 's1' ? { host: state.host, cwd: state.cwd, hostOwned: state.hostOwned } : null,
            phoneNamed: async (id, requested) => {
                state.reads++
                return state.named && id === 's1' && (requested.startsWith('~/proj/') || requested === '/project/report.html')
            },
            async fetchPhone(id, raw, signal) {
                calls.push({ id, raw, signal })
                await state.pause
                if (raw === 'error') throw new Error(home + host)
                const extension = raw.split('.').pop()!
                if (raw === 'protected' || raw === 'not_mentioned' || raw === 'outside_roots') return { ok: false, reason: raw }
                const bytes = raw === 'large.bin' ? Buffer.alloc(24 * 1024 * 1024) : raw === 'large.html'
                    ? Buffer.concat([Buffer.from(html), Buffer.alloc(12 * 1024 * 1024, 32)])
                    : Buffer.from(extension === 'html' ? html : words)
                return { ok: true, bytes, name: raw, requested: raw.startsWith('/') || raw.startsWith('~/') ? raw : '~/proj/' + raw, extension, modifiedAt: new Date().toISOString() }
            }
        }
    })
    const { port } = await server.apply({ enabled: true, port: 0 } as never)
    const base = 'http://127.0.0.1:' + port
    const drive = pair('drive')
    const other = pair('drive')
    const watch = pair('watch')
    function ask(url: string, headers: Record<string, string> = {}, body?: object): Promise<Response> {
        return fetch(base + url, {
            headers: { cookie: drive.cookie, ...headers },
            ...(body ? { method: 'POST', body: JSON.stringify(body) } : {})
        })
    }
    const open = (raw = 'guide.txt', headers = {}, document = raw.endsWith('.html')) =>
        ask(route, headers, { session: 's1', path: raw, document, host: 'ignored' })
    return { server, home, logged, devices, calls, drive, other, watch, base, ask, open, state }
}

test.describe('Phone server', () => {
    let h: Awaited<ReturnType<typeof harness>>
    test.beforeEach(async () => { h = await harness() })
    test.afterEach(async () => {
        await h.server.stop()
        fs.rmSync(h.home, { recursive: true, force: true })
    })

    test('T1797 only a typing device on this page can start the read', async () => {
        for (const headers of [
            { cookie: h.watch.cookie }, { origin: 'https://elsewhere.invalid' }, { origin: 'null' },
            { 'sec-fetch-site': 'cross-site' }, { 'tailscale-funnel-request': '1' }
        ]) {
            expect((await h.open('guide.txt', headers)).status).toBe(403)
        }
        h.devices.revoke(h.other.id)
        expect((await h.open('guide.txt', { cookie: h.other.cookie })).status).toBe(401)
        expect((await h.ask(route, {}, { session: 's2', path: 'guide.txt', document: false })).status).toBe(404)
        expect(h.calls).toHaveLength(0)
        expect((await h.open()).status).toBe(200)
    })

    test('T1949 a phone comment retains the relative directory without disclosing a host-owned folder', async () => {
        h.state.hostOwned = true
        const result = await (await h.open('docs/report.html')).json()
        expect(result.displayRoot).toBe('docs')
        expect(JSON.stringify([result, h.logged])).not.toContain('~/proj')
    })

    test('T1949 a phone keeps open documents only while the same links still reach the same files', async () => {
        h.state.hostOwned = true
        for (const [raw, expected] of [['/project/report.html', 200], ['~/proj/home.html', 200], ['relative.html', 404]] as const) {
            h.state.cwd = '~/proj'
            const doc = await (await h.open(raw)).json()
            expect(doc.status).toBe('ok')
            h.state.cwd = undefined
            expect.soft((await h.ask(doc.url)).status, raw).toBe(expected)
            expect.soft((await h.ask(doc.rawUrl)).status, raw).toBe(expected)
        }
    })

    test('T1797 raw and frame reads require a live grant and one exact file', async () => {
        const response = await h.open('report.html')
        expect(response.status).toBe(200)
        const doc = await response.json()
        expect(doc.target).toEqual({ id: 's1', name: 'Walk', agent: 'claude' })
        expect(doc.url).toMatch(/^\/doc\/[^/]+\/report.html$/)
        expect(doc.rawUrl).not.toContain('report.html')
        expect(doc.rawUrl).not.toContain('proj')
        for (const address of [doc.url, doc.rawUrl]) {
            const forbidden: Record<string, string>[] = [{ cookie: h.other.cookie }, { cookie: h.watch.cookie }, { 'tailscale-funnel-request': '1' }]
            if (address === doc.rawUrl) forbidden.push({ cookie: '' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' })
            for (const headers of forbidden) {
                expect((await h.ask(address, headers)).ok).toBe(false)
            }
            expect((await h.ask(address + (address.includes('?') ? '&' : '?') + 'session=s2&path=other')).ok).toBe(false)
        }
        const frame = await h.ask(doc.url)
        expect(frame.headers.get('content-security-policy')).toContain('sandbox ' + PHONE_DOC_SANDBOX)
        expect(frame.headers.get('content-security-policy')).toContain("connect-src 'none'")
        expect(frame.headers.get('cache-control')).toBe('no-store')
        expect(await frame.text()).toContain(PHONE_DOC_BRIDGE)
        expect((await h.ask(doc.url.replace('report.html', 'side.png'))).status).toBe(404)
        const saved = await h.ask(doc.rawUrl + '&download=1')
        expect(saved.headers.get('content-disposition')).toContain('attachment')
        expect(saved.headers.get('content-type')).toBe('application/octet-stream')
        expect(await saved.text()).toBe(html)
        expect(h.calls).toHaveLength(1)
        expect(JSON.stringify([doc, h.logged])).not.toContain(host)
        expect(JSON.stringify([doc, h.logged])).not.toContain(h.home)
        h.devices.revoke(h.drive.id)
        expect((await h.ask(doc.url)).ok).toBe(false)
    })

    test('T1797 a stale pairing cannot override an owner login, a different live pairing still conflicts', async () => {
        const owner = { 'tailscale-user-login': 'test@example.org', 'x-forwarded-for': '100.70.1.2' }
        h.devices.revoke(h.drive.id)
        for (const cookie of [h.drive.cookie, 'climanager_phone=old', '']) {
            const headers = { ...owner, cookie }
            const doc = await (await h.open('report.html', headers)).json()
            expect.soft((await h.ask(doc.url, headers)).status).toBe(200)
            expect((await h.ask(doc.rawUrl, headers)).status).toBe(200)
            for (const paired of [h.other, h.watch]) {
                expect((await h.ask(doc.url, { ...owner, cookie: paired.cookie })).status).toBe(404)
            }
        }
        expect((await h.open('report.html', { cookie: h.drive.cookie })).status).toBe(401)
    })

    test('T1797 only frame GETs share a recent conversation check, per address and without extending it', async () => {
        const original = Date.now
        let now = original()
        Date.now = () => now
        try {
            const doc = await (await h.open('report.html')).json()
            expect(h.state.reads).toBe(1)
            for (let i = 0; i < 10; i++) {
                expect((await h.ask(doc.url)).status).toBe(200)
                now += 250
            }
            expect(h.state.reads).toBe(2)
            expect((await h.ask(doc.rawUrl)).status).toBe(200)
            expect((await h.ask(doc.rawUrl + '&download=1')).status).toBe(200)
            expect(h.state.reads).toBe(4)
            const next = await (await h.open('report.html')).json()
            expect(h.state.reads).toBe(5)
            expect((await h.ask(next.url)).status).toBe(200)
            expect(h.state.reads).toBe(6)
            now += 501
            h.state.named = false
            expect((await h.ask(doc.url)).status).toBe(404)
            expect(h.state.reads).toBe(7)
            expect((await h.ask(next.rawUrl)).status).toBe(404)
            expect((await h.ask(next.url)).status).toBe(404)
        } finally {
            Date.now = original
        }
    })

    test('T1797 recent frame grants still check the device, session and destination every time', async () => {
        for (const action of ['move', 'close', 'revoke']) {
            const doc = await (await h.open('report.html')).json()
            expect((await h.ask(doc.url)).status).toBe(200)
            if (action === 'move') h.state.host = 'other'
            if (action === 'close') h.server.forgetSession('s1')
            if (action === 'revoke') h.devices.revoke(h.drive.id)
            expect((await h.ask(doc.url, { cookie: '' })).status).toBe(404)
            h.state.host = host
            expect((await h.ask(doc.url, { cookie: '' })).status).toBe(404)
        }
    })

    test('T1797 a sandbox reload uses the original access without cookies and never grants raw bytes', async () => {
        const doc = await (await h.open('report.html')).json()
        const reload = { cookie: '', 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'iframe' }
        expect((await h.ask(doc.url, reload)).status).toBe(200)
        expect((await h.ask(doc.rawUrl, reload)).ok).toBe(false)
        expect((await h.ask(doc.url, { ...reload, 'tailscale-funnel-request': '1' })).status).toBe(403)
        expect((await h.ask(doc.url.replace('report.html', 'side.png'), reload)).status).toBe(404)
        const badHost = await new Promise<number>((resolve, reject) => {
            http.get(h.base + doc.url, { headers: { ...reload, host: 'outside.invalid' } }, (res) => {
                res.resume()
                resolve(res.statusCode!)
            }).on('error', reject)
        })
        expect(badHost).toBe(421)
        const allowed = h.server.stillAllowed.bind(h.server)
        h.server.stillAllowed = () => false
        expect((await h.ask(doc.url, reload)).ok).toBe(false)
        h.server.stillAllowed = allowed
        const next = await (await h.open('report.html')).json()
        h.devices.revoke(h.drive.id)
        expect((await h.ask(next.url, reload)).ok).toBe(false)
        expect(h.calls).toHaveLength(2)
    })

    test('T1797 refused reads record only the decision for the session', async () => {
        for (const reason of ['protected', 'outside_roots', 'not_mentioned']) {
            expect((await h.open(reason)).status).toBe(403)
            expect(h.logged.pop()).toBe('remote file refused (' + reason + ')')
        }
        expect(h.logged).toEqual([])
    })

    for (const change of ['close', 'move']) {
        test('T1797 a session can ' + change + ' during a transfer without revoking the phone', async () => {
            let finish!: () => void
            h.state.pause = new Promise<void>((resolve) => { finish = resolve })
            const pending = h.open().then((r) => r.json()).catch(() => null)
            try {
                await expect.poll(() => h.calls.length).toBe(1)
                if (change === 'close') h.server.forgetSession('s1')
                else h.state.host = 'other'
            } finally {
                finish()
            }
            expect(await pending).toMatchObject({ reason: change === 'close' ? 'unknown_session' : 'session_changed' })
            expect(h.logged).toEqual([])
        })
    }

    test('T1797 one phone cannot claim both fetch slots and a busy server is distinct from an offline host', async () => {
        let finish!: () => void
        h.state.pause = new Promise<void>((resolve) => { finish = resolve })
        const first = h.open()
        const more: Promise<Response>[] = []
        try {
            await expect.poll(() => h.calls.length).toBe(1)
            const duplicate = h.open()
            more.push(duplicate)
            const busy = await Promise.race([duplicate.then((r) => r.json()), new Promise((resolve) => setTimeout(resolve, 1500))])
            expect(busy).toMatchObject({ reason: 'busy' })
            more.push(h.open('guide.txt', { cookie: h.other.cookie }))
            await expect.poll(() => h.calls.length).toBe(2)
            expect(await (await h.open()).json()).toMatchObject({ reason: 'busy' })
        } finally {
            finish()
            await Promise.all([first, ...more])
        }
        expect((await first).ok).toBe(true)
        expect((await more[1]).ok).toBe(true)
    })

    test('T1797 two downloads leave room for frames and pictures, a busy frame never returns JSON', async () => {
        const file = await (await h.open('large.bin')).json()
        const doc = await (await h.open('large.html')).json()
        const picture = await (await h.open('map.png')).json()
        expect(picture.kind).toBe('image')
        const held: http.IncomingMessage[] = []
        const hold = async (url: string) => {
            const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
                http.get(h.base + url, { headers: { cookie: h.drive.cookie } }, resolve).on('error', reject)
            })
            held.push(response)
            expect(response.statusCode).toBe(200)
        }
        try {
            const download = file.rawUrl + '&download=1'
            await hold(download)
            await hold(download)
            expect((await h.ask(download)).status).toBe(429)
            expect.soft((await h.ask(picture.rawUrl)).status).toBe(200)
            await hold(doc.url)
            await hold(doc.url)
            const busy = await h.ask(doc.url)
            expect(busy.status).toBe(429)
            expect(busy.headers.get('content-type')).toContain('text/plain')
            expect(await busy.text()).toMatch(/try again/i)
            for (let i = 0; i < 7; i++) expect((await h.open()).status).toBe(200)
            expect((await h.ask(doc.url)).status).toBe(404)
            expect((await h.ask(picture.rawUrl)).status).toBe(200)
        } finally {
            for (const response of held) response.destroy()
        }
    })

    test('T1797 stalled responses never block fetches or another phone and time out without progress', async () => {
        const own = await (await h.open('large.bin')).json()
        const other = { cookie: h.other.cookie }
        const otherFile = await (await h.open('small.txt', other)).json()
        const hold = () => new Promise<http.IncomingMessage>((resolve, reject) => {
            http.get(h.base + own.rawUrl, { headers: { cookie: h.drive.cookie } }, resolve).on('error', reject)
        })
        const held: http.IncomingMessage[] = []
        try {
            held.push(await hold(), await hold())
            expect(held.map((res) => res.statusCode)).toEqual([200, 200])
            expect((await h.open('next.txt', other)).status).toBe(200)
            expect((await h.ask(otherFile.rawUrl, other)).status).toBe(200)
            expect((await h.open()).status).toBe(200)
            const probe = () => fetch(h.base + own.rawUrl, { method: 'HEAD', headers: { cookie: h.drive.cookie } }).then((res) => res.status)
            expect(await probe()).toBe(429)
            await expect.poll(probe, { timeout: 20_000, intervals: [500, 1000] }).toBe(200)
        } finally {
            for (const res of held) res.destroy()
        }
    })

    test('T1797 text preview masks lines and cannot be loaded as a document', async () => {
        const info = await (await h.open()).json()
        expect(info.content).toBe(maskSecretLines(words.split('\n'), { joinLines: false }).lines.join('\n'))
        expect(info.maskedValues).toBe(1)
        expect((await h.open('guide.txt', {}, true)).status).toBe(415)
        const error = await h.open('error')
        expect(error.status).toBe(503)
        expect(await error.json()).toEqual({ error: 'internal' })
        expect(h.logged.join(' ')).not.toContain(host)
    })

    test('T1797 a rewind, rerouting or closing the session invalidates the URL', async () => {
        const doc = await (await h.open('report.html')).json()
        expect((await h.ask(doc.url)).ok).toBe(true)
        h.state.named = false
        expect((await h.ask(doc.rawUrl)).ok).toBe(false)
        expect((await h.ask(doc.url)).ok).toBe(false)
        h.state.named = true
        const next = await (await h.open('report.html')).json()
        h.state.host = 'elsewhere'
        expect((await h.ask(next.rawUrl)).ok).toBe(false)
        h.state.host = host
        const last = await (await h.open('report.html')).json()
        h.server.forgetSession('s1')
        expect((await h.ask(last.rawUrl)).ok).toBe(false)
        expect((await h.ask(last.url)).ok).toBe(false)
    })

    test('T1797 a changed grant during the copy withholds the result', async () => {
        let finish!: () => void
        h.state.pause = new Promise<void>((resolve) => { finish = resolve })
        const pending = h.open()
        try {
            await expect.poll(() => h.calls.length).toBe(1)
            h.state.named = false
        } finally {
            finish()
        }
        expect(await (await pending).json()).toMatchObject({ status: 'refused', reason: 'not_mentioned' })
        expect(h.logged).toEqual(['remote file refused (not_mentioned)'])
    })

    test('T1797 an old address expires when the bounded store fills', async () => {
        const first = await (await h.open()).json()
        for (let i = 0; i < 8; i++) {
            const newer = await (await h.open()).json()
            expect(newer.rawUrl).not.toBe(first.rawUrl)
            expect((await h.ask(newer.rawUrl)).status).toBe(200)
        }
        expect((await h.ask(first.rawUrl)).status).toBe(404)
    })

    test('T1797 the owner grant survives a change of address family', async () => {
        const owner = { cookie: '', 'tailscale-user-login': 'test@example.org', 'x-forwarded-for': '100.70.1.2' }
        const info = await (await h.open('guide.txt', owner)).json()
        expect((await h.ask(info.rawUrl, owner)).ok).toBe(true)
        const ipv6 = { ...owner, 'x-forwarded-for': 'fd7a:115c:a1e0::123' }
        expect((await h.ask(info.rawUrl, ipv6)).status).toBe(200)
        expect((await h.ask(info.rawUrl, { ...ipv6, 'tailscale-user-login': 'someone@example.org' })).ok).toBe(false)
        expect((await h.ask(info.rawUrl, { ...ipv6, 'x-forwarded-for': '192.168.1.1' })).ok).toBe(false)
        expect((await h.ask(info.rawUrl)).ok).toBe(false)
    })

    for (const action of ['revoke', 'close', 'off']) {
        test('T1797 ' + action + ' cancels the transfer and discards a late success', async () => {
            let finish!: () => void
            h.state.pause = new Promise<void>((resolve) => { finish = resolve })
            const pending = h.open().then((r) => r.text()).catch(() => '')
            try {
                await expect.poll(() => h.calls.length, { timeout: 2500 }).toBe(1)
                if (action === 'revoke') h.devices.revoke(h.drive.id)
                if (action === 'close') h.server.forgetSession('s1')
                if (action === 'off') await h.server.stop()
                expect(h.calls[0].signal.aborted).toBe(true)
            } finally {
                finish()
            }
            expect(await pending).not.toContain('rawUrl')
            expect(h.logged).toEqual([])
        })
    }

    test('T1797 revocation while the request body is arriving prevents even a probe', async () => {
        const req = http.request(h.base + route, { method: 'POST', headers: { cookie: h.drive.cookie } })
        const answer = new Promise<number>((resolve, reject) => {
            req.on('response', (res) => { res.resume(); resolve(res.statusCode!) })
            req.on('error', reject)
        })
        req.write('{"session":"s1",')
        await new Promise((resolve) => setTimeout(resolve, 100))
        h.devices.revoke(h.drive.id)
        req.end('"path":"guide.txt","document":false}')
        expect(await answer).toBe(401)
        expect(h.calls).toHaveLength(0)
    })
})

test('T1798 one authenticated route for tmux, daemon and host-owned sessions', async () => {
    const box = sandbox()
    try {
        const dir = path.join(box.root, 'remote-files')
        const project = path.join(box.home, 'proj')
        fs.mkdirSync(project)
        const absolute = path.join(project, 'result.txt')
        fs.writeFileSync(absolute, words)
        const cases: [RemoteTarget, string][] = [
            [{ host: 'tmux-peer', cwd: '~/proj' }, 'result.txt'],
            [{ host: 'daemon-peer', via: 'daemon', cwd: project }, 'result.txt'],
            [{ host: 'host-peer', via: 'daemon', hostOwned: true }, '~/proj/result.txt'],
            [{ host: 'host-peer', via: 'daemon', hostOwned: true }, absolute]
        ]
        let session: RemoteTarget | null = null
        let answer = ''
        const reader = new RemoteFiles({
            dir, controlDir: path.join(box.root, 'control'), sshBinary: path.join(box.bin, 'ssh'),
            session: (id) => id === 's1' ? session : null,
            mentioned: async (_id, cwd) => mentionedPaths([{ role: 'assistant', ts: null, parts: [{ kind: 'text', text: answer }] }], cwd, '/~')
        })
        const { open, ask, server, home } = await harness(reader)
        try {
            for (const [remote, name] of cases) {
                session = remote
                fs.writeFileSync(box.log, '')
                answer = '[Result](' + name + ')'
                expect((await open('~/proj/other.txt')).status).toBe(403)
                expect(fs.readFileSync(box.log, 'utf8')).toBe('')
                const result = await open(name)
                expect(result.status).toBe(200)
                const info = await result.json()
                expect(info.maskedValues).toBe(1)
                expect(JSON.stringify(info)).not.toContain(remote.host)
                expect(await (await ask(info.rawUrl)).text()).toBe(words)
                answer = 'An unrelated turn'
                expect((await ask(info.rawUrl)).status).toBe(404)
                expect(fs.readFileSync(box.log, 'utf8').trim().split('\n')).toEqual(['ssh ' + remote.host, 'ssh ' + remote.host])
                expect(fs.existsSync(dir)).toBe(false)
            }
            expect(await (await open('result.txt')).json()).toMatchObject({ reason: 'unknown_cwd' })
        } finally {
            await server.stop()
            fs.rmSync(home, { recursive: true, force: true })
        }
    } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})
