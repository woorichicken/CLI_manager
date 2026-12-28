import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import path from 'path'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import type { RemoteApiRequest } from '../../src/main/RemoteControlApi'
import { RemoteFiles } from '../../src/main/RemoteFiles'
import { mentionedPaths } from '../../src/renderer/src/components/ChatView/chatMentions'
import { sandbox } from './fixtures/fake-ssh-host'

const remote = { host: 'peer', hostId: 'h', hostOwned: true, via: 'daemon' }
const session = { id: 's1', name: 'Report' }

function service(sessions: object[], reply: (request: RemoteApiRequest) => unknown = () => []) {
    let workspaces = [{ id: 'ws', path: '/workspace', sessions }]
    const host = { id: 'h', name: 'Peer', target: 'peer', enabled: true, runsCliManager: true, createdAt: 1 }
    const events: unknown[] = []
    const api = new ControlApiService({
        store: {
            get: (key: string) => key === 'workspaces' ? structuredClone(workspaces) : undefined,
            set: (_key: string, value: typeof workspaces) => { workspaces = value }
        },
        terminals: { events: new EventEmitter(), hasTerminal: () => false },
        mirror: new Proxy({}, { get: () => () => false }),
        hookStatus: () => null,
        broadcast: (_channel: string, event: unknown) => events.push(event),
        remoteHosts: () => [host],
        remoteApi: async (_destination: string, _name: string, request: RemoteApiRequest) => ({
            status: 200, headers: {}, body: Buffer.from(JSON.stringify(await reply(request)))
        })
    } as unknown as ControlApiDeps)
    return { api, host, events, stored: () => workspaces[0].sessions }
}

test('T1949 a relative link follows the owning app’s project without exposing the folder to a window', async () => {
    const box = sandbox()
    try {
        const project = { ...session, cwd: path.join(box.home, 'project') }
        const viewer = service([{ ...session, remote }], () => service([project]).api.listHostMetadata())
        const files = new RemoteFiles({
            dir: path.join(box.root, 'copies'), controlDir: path.join(box.root, 'ctl'), sshBinary: path.join(box.bin, 'ssh'),
            session: id => {
                if (typeof viewer.api.remoteFileSession === 'function') return viewer.api.remoteFileSession(id)
                const peer = viewer.api.getSession(id).remote
                return peer && { host: peer.host, cwd: peer.cwd ?? undefined }
            },
            mentioned: async (_id, cwd) => mentionedPaths([{ role: 'assistant', ts: null, parts: [{ kind: 'text', text: '[Report](docs/report.md)' }] }], cwd, '/~')
        })
        for (const name of ['first', 'second']) {
            project.cwd = path.join(box.home, name)
            fs.mkdirSync(path.join(project.cwd, 'docs'), { recursive: true })
            fs.writeFileSync(path.join(project.cwd, 'docs/report.md'), name)
            await viewer.api.refreshHostMetadata(remote.host)
            const result = await files.fetch(session.id, 'docs/report.md')
            expect.soft(result, JSON.stringify(result)).toMatchObject({ status: 'ok' })
            if (result.status === 'ok') expect(fs.readFileSync(result.path, 'utf8')).toBe(name)
            const phone = await files.fetchPhone(session.id, 'docs/report.md', new AbortController().signal)
            expect(phone.ok && phone.bytes.toString(), phone.ok ? name : phone.reason).toBe(name)
            expect(await files.fetch(session.id, 'docs/other.md')).toMatchObject({ reason: 'not_mentioned' })
            expect(JSON.stringify([viewer.stored(), viewer.events, viewer.api.getSession(session.id), result])).not.toContain(project.cwd)
            expect(viewer.api.listHostMetadata()).toEqual([])
        }
    } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})

test('T1949 a host folder is scoped to the matching host-owned row and replaced on every list', async () => {
    const owner = service([session, { id: 's2', name: 'Remote', remote }])
    const [record] = owner.api.listHostMetadata()
    expect(record.fileCwd).toBe('/workspace')
    let rows: object[] = [record]
    const viewer = service([
        { ...session, remote },
        { id: 's2', name: 'Other', remote: { ...remote, host: 'elsewhere' } },
        { id: 's3', name: 'Explicit', remote: { host: 'peer', cwd: '~/original' } }
    ], () => rows)
    const cwd = (id = 's1') => viewer.api.remoteFileSession(id)?.cwd
    expect(cwd()).toBeUndefined()
    for (const fileCwd of [undefined, 7, 'relative', '~/home', '/~/home', '/one/../two', '/bad\nname', '/bad\u007f', '/bad\u0085', '/' + '한'.repeat(1400)]) {
        rows = [record, { ...record, id: 's2' }, { ...record, id: 's3' }]
        await viewer.api.refreshHostMetadata(remote.host)
        expect(cwd()).toBe('/workspace')
        expect(cwd('s2')).toBeUndefined()
        expect(cwd('s3')).toBe('~/original')
        rows = [{ ...record, fileCwd, cwd: '/legacy' }]
        await viewer.api.refreshHostMetadata(remote.host)
        expect(cwd()).toBeUndefined()
    }
    rows = [record]
    await viewer.api.refreshHostMetadata(remote.host)
    viewer.host.enabled = false
    expect(cwd()).toBeUndefined()
    viewer.host.enabled = true
    rows = []
    await viewer.api.refreshHostMetadata(remote.host)
    expect(cwd()).toBeUndefined()
})

for (const edit of ['memo', 'rename']) {
    test(`T1949 the folder stays in place through a poll overlapping a ${edit}`, async () => {
        const [record] = service([session]).api.listHostMetadata()
        const posted = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const viewer = service([{ ...session, remote }], async request => {
            if (request.method === 'POST') {
                posted.resolve()
                await release.promise
                return { ok: true }
            }
            return request.path.includes('view=') ? [record] : { ...record, name: 'Updated' }
        })
        const { api } = viewer
        const cwd = () => api.remoteFileSession(session.id)?.cwd
        await api.refreshHostMetadata(remote.host)
        expect(cwd()).toBe('/workspace')
        const pending = edit === 'memo' ? api.saveWindowMemo(session.id, 'note') : api.renameSession(session.id, 'Updated')
        try {
            await posted.promise
            record.fileCwd = '/next'
            await api.refreshHostMetadata(remote.host)
            expect.soft(cwd()).toBe('/workspace')
        } finally {
            release.resolve()
            await pending
        }
        if (edit === 'memo') await expect.poll(viewer.stored).toMatchObject([{ hostMemo: { base: ['note'] } }])
        expect(cwd()).toBe('/workspace')
        await api.refreshHostMetadata(remote.host)
        expect(cwd()).toBe('/next')
    })
}

test('T1949 a failed lookup keeps the confirmed folder until a successful list replaces it', async () => {
    const [record] = service([session]).api.listHostMetadata()
    let online = true
    const { api } = service([{ ...session, remote }], () => {
        if (!online) throw new Error('Unavailable')
        return [record]
    })
    await api.refreshHostMetadata(remote.host)
    online = false
    await api.refreshHostMetadata(remote.host)
    expect(api.remoteFileSession(session.id)?.cwd).toBe('/workspace')
    online = true
    record.fileCwd = '/next'
    await api.refreshHostMetadata(remote.host)
    expect(api.remoteFileSession(session.id)?.cwd).toBe('/next')
})

test('T1949 replacing a host entry at the same address needs one fresh list', async () => {
    const [record] = service([session]).api.listHostMetadata()
    const { api, host } = service([{ ...session, remote }], () => [record])
    const cwd = () => api.remoteFileSession(session.id)?.cwd
    await api.refreshHostMetadata(remote.host)
    expect(cwd()).toBe('/workspace')
    host.id = 'replacement'
    api.expireHostAiMarks()
    expect(cwd()).toBeUndefined()
    record.fileCwd = '/next'
    await api.refreshHostMetadata(remote.host)
    expect(cwd()).toBe('/next')
})

test('T1949 retargeting a host discards its folder even when the old address comes back', async () => {
    const [record] = service([session]).api.listHostMetadata()
    const { api, host } = service([{ ...session, remote }], () => [record])
    const cwd = () => api.remoteFileSession(session.id)?.cwd
    await api.refreshHostMetadata(remote.host)
    expect(cwd()).toBe('/workspace')
    host.target = 'elsewhere'
    api.expireHostAiMarks()
    expect(cwd()).toBeUndefined()
    host.target = remote.host
    api.expireHostAiMarks()
    expect(cwd()).toBeUndefined()
    await api.refreshHostMetadata(remote.host)
    expect(cwd()).toBe('/workspace')
})
