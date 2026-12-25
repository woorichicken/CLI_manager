import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps, type SendInputInput } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'

/**
 * T1552 (unit) — who may start a new shell in a session whose shell the terminal daemon took down, and with what: Enter
 * alone, asked for over `/input` or `send_input`, in a session of this Mac. The app run is `t1552-lost-shell-enter.spec`.
 */

const LOST = 's-lost'
const ENDED = 's-ended'
const REMOTE = 's-remote'
const FOREIGN = 's-foreign'
const ASKED = { mayStartShell: true as const }

function make(options: { starts?: boolean; agent?: boolean } = {}) {
    const sessions = [
        { id: LOST, name: 'Lost', cwd: '/work', ...(options.agent ? { initialCommand: 'claude' } : {}) },
        { id: ENDED, name: 'Ended', cwd: '/work' },
        { id: REMOTE, name: 'Remote', cwd: '/work', remote: { host: 'mini', via: 'daemon' } },
        { id: FOREIGN, name: 'Foreign', cwd: '/work', fromOtherMac: 'MacBook' }
    ]
    const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'W', path: '/work', sessions }] }
    const ended = new Set([LOST, ENDED, REMOTE, FOREIGN])
    const written: string[] = []
    const started: string[] = []
    const events = new EventEmitter()
    const terminals = {
        events,
        hasTerminal: () => true,
        attachedPty: (id: string) => `${id}:${started.length}`,
        awaitsNewShell: (id: string) => ended.has(id) && id !== ENDED,
        isAlive: (id: string) => !ended.has(id),
        startUnseen: async (id: string) => {
            started.push(id)
            if (options.starts === false) return false
            ended.delete(id)
            events.emit('created', id, 80, 24)
            events.emit('replaced', id)
            return false
        },
        writeInput: (_id: string, text: string) => (written.push(text), true)
    }
    const mirror = new Proxy(
        { lastOutputAt: () => 0, lastScreenChangeAt: () => 0, hasExited: (id: string) => ended.has(id), flush: async () => undefined, screen: () => [] as string[], tail: () => [] as string[], size: () => ({ cols: 80, rows: 24 }) },
        { get: (target, key) => (key in target ? (target as Record<string | symbol, unknown>)[key] : () => null) }
    )
    const quiet = new Proxy({}, { get: () => () => false })
    const service = new ControlApiService({
        store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) },
        terminals, mirror, broadcast: () => undefined, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet
    } as unknown as ControlApiDeps)
    const refused = async (id: string, input: SendInputInput): Promise<string> =>
        service.sendInput(id, input).then(() => 'taken', (error: { status: number; code: string }) => `${error.status} ${error.code}`)
    return { service, written, started, refused }
}

test('the list tells a session that lost its shell from one that ended, and leaves another Mac\'s out', () => {
    const lost = Object.fromEntries(make().service.listSessions({ scope: 'all' }).map((one) => [one.id, one.hostLost]))
    expect(lost).toEqual({ [LOST]: true, [ENDED]: false, [REMOTE]: false, [FOREIGN]: false })
})

test('Enter alone starts it, however it is written, and nothing is typed', async () => {
    for (const input of [{ keys: ['enter'] }, { text: '' }, { text: '\n', submit: false }]) {
        const { service, started, written } = make()
        expect(await service.sendInput(LOST, { ...input, ...ASKED }), JSON.stringify(input)).toMatchObject({ restarted: true, hostLost: false })
        expect([started, written]).toEqual([[LOST], []])
    }
})

test('anything else is refused by name and starts nothing', async () => {
    const others: SendInputInput[] = [{ text: 'ls' }, { text: 'ls\n', submit: false }, { keys: ['a'] }, { keys: ['enter', 'a'] }, { keys: ['escape'] }, { text: '', submit: false }, { text: 'ls', force: true }, { keys: ['enter'], requireForeground: 'not-shell' }]
    expect(await make().refused(LOST, { ...ASKED })).toBe('400 bad_request')
    for (const input of others) {
        const { refused, started, written } = make()
        expect(await refused(LOST, { ...input, ...ASKED }), JSON.stringify(input)).toBe('409 host_lost')
        expect([started, written]).toEqual([[], []])
    }
})

test('a shell that ended, and a session of another Mac, stay as they were', async () => {
    for (const id of [ENDED, REMOTE, FOREIGN]) {
        const { refused, started } = make()
        expect(await refused(id, { keys: ['enter'], ...ASKED }), id).toBe('409 exited')
        expect(started).toEqual([])
    }
})

test('a bot being woken, a Chat, a job and a phone\'s Chat start none', async () => {
    const { service, refused, started, written } = make()
    expect(await refused(LOST, { text: '', submit: true, refuseDraft: true, botPreamble: true })).toBe('409 exited')
    expect(await refused(LOST, { keys: ['enter'] })).toBe('409 exited')
    await expect(service.typeForChat(LOST, '')).rejects.toMatchObject({ code: 'exited' })
    expect(await service.typeIntoLoop(LOST, '')).toBe('gone')
    expect([started, written]).toEqual([[], []])
})

test('what was received for the old shell goes into no new one', async () => {
    const { service, refused, started, written } = make()
    const [enter, again, text] = await Promise.all([
        service.sendInput(LOST, { keys: ['enter'], ...ASKED }), refused(LOST, { keys: ['enter'], ...ASKED }), refused(LOST, { text: 'rm x' })
    ])
    expect(enter.restarted).toBe(true)
    expect([again, text]).toEqual(['409 disconnected', '409 disconnected'])
    expect([started, written]).toEqual([[LOST], []])
})

test('no new shell is said so', async () => {
    expect(await make({ starts: false }).refused(LOST, { keys: ['enter'], ...ASKED })).toBe('409 restart_failed')
})

test('an agent that did not come back is named, over MCP too', async () => {
    const call = async (args: Record<string, unknown>): Promise<string> => {
        const { service } = make({ agent: true })
        const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_input', arguments: { session_id: LOST, keys: ['enter'], ...args } } })
        const answer = await handleMcpBody(service, body, 't1552', 't1552', new AbortController().signal) as { result: { content: Array<{ text: string }> } }
        return answer.result.content[0].text
    }
    expect(JSON.parse(await call({})).session).toMatchObject({ restarted: true, note: expect.stringContaining('not opened again') })
    expect(await call({ wait_seconds: 1 })).toMatch(/^restarted: true\. .*not opened again/)
})
