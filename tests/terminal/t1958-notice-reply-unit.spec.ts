import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { memory, owner } from './fixtures/owner-mac'
import { sandbox } from './fixtures/fake-ssh-host'
import { NoticeStore, noticeLine, releaseLine } from '../../src/main/NoticeStore'
import { NoticeShare, NOTICE_OLDER_RETRY_MS } from '../../src/main/NoticeShare'
import type { ControlApiDeps } from '../../src/main/ControlApiService'

const quiet = '(No reply needed — keep doing what you were doing.)'
const reply = '(Please reply after you finish what you are doing.)'
const input = { text: 'Any issues?', to: { all: true }, untilReleased: true } as const

async function serve(deps: Partial<ControlApiDeps>, run: (call: (route: string, body?: unknown) => Promise<Response>) => Promise<void>) {
    const box = sandbox()
    const host = await owner(box, deps)
    try {
        const { url, token } = JSON.parse(fs.readFileSync(path.join(box.home, '.climanager/control-api.json'), 'utf8'))
        await run((route, body) => fetch(url + route, {
            method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        }))
    } finally {
        await host.stop()
        fs.rmSync(box.root, { recursive: true, force: true })
    }
}

test('T1958 notices keep the original ending by default and on release, including after edits and restart', async () => {
    const disk = memory()
    const notices = new NoticeStore(disk)
    await serve({ notices }, async call => {
        const { notice } = await (await call('/v1/notices', input)).json()
        expect(notice.line).toBe('[Notice · until released] Any issues? ' + quiet)
        expect(notices.get(notice.id)?.windowVersion).toBeUndefined()
        const route = '/v1/notices/' + notice.id
        const edited = await (await call(route, { requestReply: true })).json()
        expect(edited.notice).toMatchObject({ requestReply: true, line: '[Notice · until released] Any issues? ' + reply })
        await call(route, { text: 'Any issues?\nPlease explain.' })
        const saved = new NoticeStore(disk).get(notice.id)!
        expect(noticeLine(saved)).toBe('[Notice · until released] Any issues?\nPlease explain.\n' + reply)
        expect(releaseLine(saved)).toContain(quiet)
        expect(saved.windowVersion).toBeUndefined()
        expect((await call(route, { requestReply: 'false' })).status).toBe(400)
        expect((await call('/v1/notices', { ...input, requestReply: 1 })).status).toBe(400)
        expect((await (await call('/v1/health')).json()).features).toContain('notice-request-reply')
    })
})

test('T1958 MCP can request and withdraw a reply', async () => {
    await serve({ notices: new NoticeStore(memory()) }, async call => {
        const init = await (await call('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })).json()
        expect(init.result.instructions).toContain('Reply after your current task only if the notice asks for a reply.')
        const tool = async (name: string, args: unknown) => {
            const answer = await call('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
            const { result } = await answer.json()
            expect(result.isError).not.toBe(true)
            return JSON.parse(result.content[0].text).notice
        }
        const made = await tool('add_notice', { text: input.text, all: true, days: 1, request_reply: true })
        expect(made.line).toContain(reply)
        expect((await tool('update_notice', { notice_id: made.id, request_reply: false })).line).toContain(quiet)
    })
})

test('T1958 an older peer receives ordinary notices but never a reply request with the wrong ending', async () => {
    const store = new NoticeStore(memory())
    const target = new NoticeStore(memory())
    let features: string[] = []
    let now = Date.now()
    await serve({ notices: target }, async call => {
        const share = new NoticeShare({
            store, now: () => now, me: () => ({ id: 'source', name: 'Source' }),
            macs: () => [{ id: 'peer', name: 'Peer', host: { hostId: 'peer', name: 'Peer', target: 'peer' }, targets: ['peer'], current: true, reachable: true }],
            readOwner: async (_, route) => ({ ok: true, body: { features: route === '/v1/health' ? features : [] } }),
            call: async (_, route, body) => {
                const response = await call(route, body)
                return { status: response.status, body: Buffer.from(await response.text()) }
            }
        })
        const base = { target: input.to, until: null, macs: 'all', client: 'test' } as const
        const normal = store.create({ ...base, text: 'Keep working' })!
        const question = store.create({ ...base, text: input.text, requestReply: true })!
        await share.tick()
        expect(target.list().map(n => n.id)).toEqual([normal.id])
        expect(share.macs()[0].needsReplyUpdate).toBe(true)
        store.update(normal.id, { requestReply: true })
        await share.tick()
        expect(target.list()).toHaveLength(0)
        features = ['notice-request-reply']
        now += NOTICE_OLDER_RETRY_MS + 1
        await share.tick()
        for (const id of [question.id, normal.id]) expect(noticeLine(target.get(id)!)).toContain(reply)
    })
})

test('T1958 a relay verifies the owner before changing or creating a notice with a reply request', async () => {
    const notices = new NoticeStore(memory())
    notices.receive({ id: 'copy', text: input.text, target: input.to, until: null, createdAt: 1, updatedAt: 1, reached: [] }, { id: 'peer', name: 'Peer', former: [] }, new Set())
    const writes: unknown[] = []
    let features: string[] = []
    await serve({
        notices, remoteHosts: () => [{ name: 'Peer', target: 'peer', id: 'p', enabled: true, createdAt: 1 }],
        readOwner: async () => ({ ok: true, body: { features } }),
        askOwner: async (_, request) => { writes.push(request.body); return { ok: true, body: {} } },
        remoteApi: async (_, _name, request) => {
            if (request.method === 'POST') writes.push(JSON.parse(request.body!.toString()))
            return { status: 200, body: Buffer.from(JSON.stringify({ features })), headers: {} }
        }
    }, async call => {
        const edit = { requestReply: true }
        const create = { ...input, ...edit }
        const update = () => call('/v1/notices/copy', edit)
        const add = () => call('/v1/hosts/Peer/api/v1/notices', create)
        expect((await update()).status).toBe(409)
        expect((await add()).status).toBe(409)
        expect(writes).toEqual([])
        features = ['notice-request-reply']
        expect((await update()).status).toBe(200)
        expect((await add()).status).toBe(200)
        expect(writes).toEqual([edit, create])
    })
})
