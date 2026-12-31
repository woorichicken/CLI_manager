import { EventEmitter } from 'events'
import Module from 'module'
import { expect, test } from '@playwright/test'
import { ControlApiService, type ControlApiDeps, type SendInputInput } from '../../src/main/ControlApiService'
import type { PtyDaemonClient } from '../../src/main/ptyDaemon/PtyDaemonClient'

type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
const loader = Module as unknown as { _load: Loader }
const { TerminalManager } = (() => {
    const real = loader._load
    const key = require.resolve('../../src/main/TerminalManager')
    const previous = require.cache[key]
    delete require.cache[key]
    try {
        loader._load = function (request, parent, isMain) {
            if (request === 'node-pty') return {}
            if (request === 'electron') return { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] } }
            return real.call(this, request, parent, isMain)
        }
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
    } finally {
        loader._load = real
        if (previous) require.cache[key] = previous
        else delete require.cache[key]
    }
})()

const ENTER: SendInputInput = { keys: ['enter'], mayStartShell: true }
const there = { host: 'ssh://june@mini:2222', hostId: 'h-mini', via: 'daemon', command: 'claude' }

/** `lost`: the shell went without its program ending; `gone`: the shell is not there now. */
function api(lost: Set<string>, gone = new Set(['opened', 'theirs', 'ended', 'here', 'over-ssh'])) {
    const sessions = [
        { id: 'opened', name: 'opened from here', cwd: '/', remote: there },
        { id: 'theirs', name: 'that Mac\'s own', cwd: '/', remote: { ...there, hostOwned: true } },
        { id: 'ended', name: 'ended there', cwd: '/', remote: there },
        { id: 'here', name: 'on this Mac', cwd: '/' },
        { id: 'over-ssh', name: 'in tmux there', cwd: '/', remote: { host: 'mini', command: 'claude' } }
    ]
    const did: string[] = []
    const terminals = {
        events: new EventEmitter(), hasTerminal: () => true, attachedPty: (id: string) => id, isAlive: (id: string) => !gone.has(id),
        awaitsNewShell: (id: string) => lost.has(id),
        startUnseen: async (id: string) => { did.push(`shell ${id}`); return false },
        writeInput: (id: string, text: string) => { did.push(`typed ${id} ${text}`); return true }
    }
    const mirror = new Proxy(
        { lastOutputAt: () => 0, lastScreenChangeAt: () => 0, hasExited: (id: string) => gone.has(id), flush: async () => undefined, screen: () => [] as string[], tail: () => [] as string[], size: () => ({ cols: 80, rows: 24 }) },
        { get: (target, key) => (key in target ? (target as Record<string | symbol, unknown>)[key] : () => null) }
    )
    const quiet = new Proxy({}, { get: () => () => false })
    const service = new ControlApiService({
        store: { get: (key: string) => (key === 'workspaces' ? [{ id: 'w', name: 'W', path: '/', sessions }] : undefined), set: () => undefined },
        terminals, mirror, broadcast: () => undefined, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet
    } as unknown as ControlApiDeps)
    return {
        did,
        rows: () => Object.fromEntries(service.listSessions({ scope: 'all' }).map((row) => [row.id, [row.state, row.hostLost]])),
        send: (id: string, input: SendInputInput): Promise<string> => service.sendInput(id, input).then(() => 'taken', (error) => `${error.status} ${error.code} ${error.message}`)
    }
}

test('T2193 the list tells a shell lost on another Mac from one that ended there', () => {
    const rows = api(new Set(['opened', 'theirs', 'here', 'over-ssh'])).rows()
    expect(rows).toEqual({ opened: ['exited', true], theirs: ['exited', true], ended: ['exited', false], here: ['exited', true], 'over-ssh': ['exited', false] })
})

test('T2193 it is lost only until its shell is back', () => {
    const gone = new Set(['opened'])
    const lost = new Set(['opened'])
    const { rows } = api(lost, gone)
    expect(rows().opened).toEqual(['exited', true])
    gone.clear()
    expect(rows().opened[1], 'a shell that runs is not lost, whatever is still noted').toBe(false)
    lost.clear()
    gone.add('opened')
    expect(rows().opened, 'and it can end like any other').toEqual(['exited', false])
})

for (const input of [ENTER, { text: 'touch /tmp/x', mayStartShell: true as const }, { text: '', mayStartShell: true as const }, { ...ENTER, force: true }]) {
    test(`T2193 nothing is started or typed on another Mac by the API, and the answer says where to press Enter: ${JSON.stringify(input)}`, async () => {
        const { did, send } = api(new Set(['opened', 'theirs']))
        expect.soft(await send('opened', input)).toMatch(/^409 exited .*Do not close it: press Enter in its terminal to bring it back\.$/)
        expect.soft(await send('theirs', input)).toMatch(/^409 exited This session belongs to mini\b.*Do not close it: press Enter in its terminal here to reconnect\. If its shell ended, start it again on that Mac first\.$/)
        expect.soft(await send('ended', input)).toMatch(/^409 exited .*Close it and open a new one/)
        expect(did).toEqual([])
    })
}

async function terminal(attachOnly: boolean) {
    const live: Array<(exit: unknown) => void> = []
    let runs = true
    const pty = () => ({ owner: 'daemon', gen: 'g', pid: 1, attached: true, onData: () => undefined, onExit: (listener: (exit: unknown) => void) => { live.push(listener) }, confirmAttached: () => undefined, kill: () => undefined })
    const client = {
        features: ['foreign', 'host-sessions'], daemon: { pid: 1, generation: 'one' },
        attach: async () => (runs ? { pty: pty(), attach: { snapshot: '', cols: 80, rows: 24, title: null, exited: false } } : null),
        spawn: async () => { spawned++; return pty() }, detach: () => undefined, list: async () => null
    }
    let spawned = 0
    const terminals = new TerminalManager()
    terminals.setRemoteDaemons({ route: () => ({ target: 'mini', attachOnly, meta: {} }) as never, client: () => client as unknown as PtyDaemonClient })
    let shown = ''
    terminals['deliverOutput'] = (_id: string, data: string) => { shown += data }
    await terminals.startUnseen('s', '/')
    return {
        terminals, lose: () => live.at(-1)!({ exitCode: -1, hostLost: true }), said: () => shown,
        hostRuns: (does: boolean) => { runs = does }, spawned: () => spawned
    }
}

test('T2193 the terminal of that Mac\'s own session does not offer a new shell here', async () => {
    const theirs = await terminal(true)
    theirs.lose()
    expect.soft(theirs.said()).toContain('Terminal host on mini stopped')
    expect.soft(theirs.said()).toContain('Start it again there, then press Enter here to reconnect.')
    expect(theirs.said()).not.toContain('to start a new shell here')
    expect(theirs.terminals.awaitsNewShell('s')).toBe(true)

    theirs.hostRuns(true)
    theirs.terminals.writeInput('s', '\r')
    await expect.poll(() => theirs.terminals.awaitsNewShell('s')).toBe(false)
    expect([theirs.terminals.isAlive('s'), theirs.spawned()], 'Enter reconnects and starts nothing').toEqual([true, 0])
})

test('T2193 the terminal of a session opened from here still offers a new shell', async () => {
    const opened = await terminal(false)
    opened.lose()
    expect(opened.said()).toContain('Press Enter to start a new shell here')
    opened.hostRuns(false)
    opened.terminals.writeInput('s', '\r')
    await expect.poll(() => opened.spawned()).toBe(1)
})
