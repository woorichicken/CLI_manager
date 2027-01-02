import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { runsOnAfterEnd } from '../../src/renderer/src/utils/endSessionPrompt'

/** T2237 — Closing a session that goes on elsewhere is answered as a detach, the person's own tmux too. The sidebar's line: t2237-closing-says-what-stays-there. */

const mine = { host: 'server', tmux: { socket: 'default', name: 'work' } }
const SESSIONS = {
    'my tmux': { remote: mine },
    'my tmux, dropped': { remote: mine },
    'my tmux, over': { remote: mine },
    'our tmux': { remote: { host: 'server', tmux: { socket: 'climanager', name: 'clim-1' } } },
    'opened there': { remote: { host: 'studio', via: 'daemon' } },
    owned: { remote: { host: 'studio', via: 'daemon', hostOwned: true } },
    theirs: { fromOtherMac: { from: 'Laptop' } },
    here: {}
}

function api(over: readonly string[] = []): ControlApiService {
    const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'W', path: '/', sessions: Object.entries(SESSIONS).map(([id, more]) => ({ id, name: id, cwd: '/', ...more })) }] }
    const quiet = new Proxy({}, { get: () => () => undefined })
    const withRest = (own: object): object => new Proxy(own, { get: (target, key) => (key in target ? (target as Record<string | symbol, unknown>)[key] : () => undefined) })
    return new ControlApiService({
        store: { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } },
        terminals: withRest({ events: new EventEmitter() }), mirror: withRest({ hasExited: (id: string) => over.includes(id) }),
        relations: quiet, inbox: quiet, checklists: quiet, sessionFolders: { list: () => [] }, broadcast: () => undefined, hookStatus: () => null,
        remoteConnection: (id: string) => id === 'my tmux, over' ? undefined : { state: id === 'my tmux, dropped' ? 'waiting' : 'connected', since: 0 }
    } as unknown as ControlApiDeps)
}

test('T2237 the API says detached of every session that is known to go on, the person\'s own tmux too', async () => {
    const service = api()
    expect(Object.fromEntries(Object.keys(SESSIONS).map((id) => [id, service.closeSession(id).detached === true]))).toEqual({
        'my tmux': true, 'my tmux, dropped': false, 'my tmux, over': false, 'our tmux': false, 'opened there': false, owned: true, theirs: true, here: false
    })

})

for (const [id, answer] of [
    ['my tmux', 'Detached from this Mac. The job may still be running. Close it on the Mac that opened it, or in the tmux it was attached to.'],
    ['owned', 'Detached from this Mac. The job may still be running. Close it on the Mac that opened it, or in the tmux it was attached to.'],
    ['theirs', 'Detached from this Mac. The job may still be running. Close it on the Mac that opened it, or in the tmux it was attached to.'],
    ['our tmux', 'Closed.']
]) test(`T2237 MCP says of a closed session what is known of its job: ${id}`, async () => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'close_session', arguments: { session_id: id, force: true } } })
    const said = await handleMcpBody(api(), body, 't2237', 'test', new AbortController().signal)
    expect(said).toMatchObject({ result: { content: [{ type: 'text', text: answer }] } })
})

test('T2237 closed from a phone, the Mac is told of what goes on, not of what had ended already', () => {
    const source = readFileSync(join(__dirname, '../../src/main/index.ts'), 'utf8')
    const from = source.indexOf('        endSession: (id, by) => {')
    const block = source.slice(from, source.indexOf('\n        },', from))
    expect(block).toContain('broadcast(')
    const told = (id: string, over: string[] = []): boolean => {
        const sent: Array<{ sessionId: string; name: string; by: string; runsOn?: true }> = []
        const { endSession } = new Function('controlApiService', 'broadcast', 'PHONE_ENDED_SESSION_CHANNEL', 'ControlApiError', 'sessionById', 'runsOnAfterEnd', `return {${block}}}`)(api(over), (_: string, one: never) => sent.push(one), '', ControlApiError, (one: keyof typeof SESSIONS) => SESSIONS[one], runsOnAfterEnd) as { endSession: (id: string, by: string) => boolean }
        expect(endSession(id, 'Galaxy')).toBe(true)
        expect(sent).toMatchObject([{ sessionId: id, name: id, by: 'Galaxy' }])
        return sent[0].runsOn === true
    }
    expect(['theirs', 'owned', 'my tmux', 'my tmux, dropped', 'our tmux', 'here'].map((id) => told(id))).toEqual([true, true, true, true, false, false])
    expect(['theirs', 'owned', 'my tmux', 'my tmux, over'].map((id) => told(id, [id]))).toEqual([false, false, false, false])
})
