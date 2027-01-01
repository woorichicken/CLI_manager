import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { appLog } from '../../src/main/appLog'
import { RemoteCommands } from '../../src/main/RemoteCommands'
import { RemoteFiles } from '../../src/main/RemoteFiles'
import { RemoteTranscripts } from '../../src/main/RemoteTranscripts'

test.describe.configure({ timeout: 60_000 })

const host = 'fakehost'
const sessionId = 'afcd1234'
/** Room for a busy machine to start the fake ssh: shorter than SETTLES_WITHIN_MS, which is shorter than a test's own. */
const TIMEOUT_MS = 3_000
const SETTLES_WITHIN_MS = 10_000
let root: string
let log: Record<string, unknown>[]

test.beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 't2075-'))
    mkdirSync(join(root, 'home'))
    writeFileSync(join(root, 'held'), '')
    writeFileSync(join(root, 'clients'), '')
    log = []
    appLog.start({ dir: join(root, 'log'), enabled: true, freeBytes: () => Infinity, append: (_, line) => log.push(JSON.parse(line)) })
})

test.afterEach(() => {
    appLog.setEnabled(false)
    for (const pid of [...holders(), ...clients()]) if (isOurs(pid)) process.kill(pid, 'SIGKILL')
    rmSync(root, { recursive: true, force: true })
})

const pids = (file: string): number[] => readFileSync(join(root, file), 'utf8').split('\n').filter(Boolean).map(Number)
const holders = (): number[] => pids('held')
const clients = (): number[] => pids('clients')

function isRunning(pid: number): boolean {
    try {
        return process.kill(pid, 0)
    } catch {
        return false
    }
}

/** A pid written down here may belong to another program by now. */
function isOurs(pid: number): boolean {
    if (!isRunning(pid)) return false
    try {
        const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim()
        return command === 'sleep 60' || command.includes(root)
    } catch {
        return false
    }
}

/**
 * An ssh whose output another process holds from the start, as the kept connection's does; it runs `answer` (shell) and
 * then stays or exits. `lets go`, or a connection of its own: nothing is held.
 */
function ssh(answer: string, then: 'stays' | 'exits' | 'lets go', elsewhere = ''): string {
    const file = join(root, 'ssh')
    writeFileSync(file, `#!/bin/sh
echo $$ >> "${root}/clients"
${then === 'lets go' ? '' : `case "$*" in *ControlPath=none*) ;; *) sleep 60 ${elsewhere} & echo $! >> "${root}/held" ;; esac`}
for last; do :; done
mark=$(printf %s "$last" | grep -oE '__CLIM_[A-Z]+_[a-z0-9]+__' | head -n 1)
${answer}
${then === 'stays' ? 'exec sleep 60 >/dev/null 2>&1' : 'exit 0'}
`, { mode: 0o755 })
    return file
}

/** As Python answers, with the file's version: the plain shell's answer, without one, is compared at its end first. */
function frame(text: string, at = 0, size = at + text.length): string {
    return `printf '%s\\n@@ ${sessionId} claude 00000000-1111-2222-3333-444444444444 ${size} ${at} ${text.length} 1\\n%s' "$mark" '${text}'`
}

function chat(): { remote: RemoteTranscripts; copy: () => string } {
    const remote = new RemoteTranscripts({
        sessions: () => [{ sessionId, target: { host } }],
        onConversation: () => undefined,
        dir: join(root, 'copies'), controlDir: join(root, 'cm'), sshBinary: join(root, 'ssh'), timeoutMs: TIMEOUT_MS
    })
    const path = remote.copyPath(sessionId)
    return { remote, copy: () => existsSync(path) ? readFileSync(path, 'utf8') : '' }
}

async function settled<T>(asked: Promise<T>): Promise<T | 'still waiting'> {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<'still waiting'>((resolve) => { timer = setTimeout(resolve, SETTLES_WITHIN_MS, 'still waiting') })
    return Promise.race([asked, late]).finally(() => clearTimeout(timer))
}

const heldStill = (): boolean => holders().length > 0 && holders().every(isRunning)

for (const [what, elsewhere] of [['stdout and stderr', ''], ['stdout', '2>/dev/null'], ['stderr', '>/dev/null']]) {
    test(`T2075 a silent ssh is given up although its ${what} is held, and the next request catches the copy up`, async () => {
        const { remote, copy } = chat()
        ssh('', 'stays', elsewhere)
        expect(await settled(remote.tick())).toBeUndefined()
        expect(heldStill()).toBe(true)
        ssh(frame('caught up'), 'lets go')
        expect(await settled(remote.tick())).toBeUndefined()
        expect(clients().length).toBe(2)
        expect(copy()).toBe('caught up')
        expect(heldStill()).toBe(true)
    })
}

test('T2075 two silent requests are logged as before and the third goes over a connection of its own', async () => {
    const { remote, copy } = chat()
    ssh(`case "$*" in *ControlPath=none*) ${frame('fresh')}; exit 0 ;; esac`, 'stays')
    for (let i = 0; i < 3; i++) expect(await settled(remote.tick())).toBeUndefined()
    expect(clients().length).toBe(3)
    expect(copy()).toBe('fresh')
    expect(log).toMatchObject([
        { event: 'remote-chat-cut', route: 'kept', why: 'silent', bytes: 0, tries: 2 },
        { event: 'remote-chat-answers', tries: 2 }
    ])
})

test('T2075 what arrived before the silence is kept', async () => {
    const { remote, copy } = chat()
    ssh(`${frame('first ', 0, 12)}; printf '@@ unfinished'`, 'stays')
    expect(await settled(remote.tick())).toBeUndefined()
    expect(copy()).toBe('first ')
    ssh(frame('second', 6), 'lets go')
    await settled(remote.tick())
    expect(copy()).toBe('first second')
})

test('T2075 an ssh that ended by itself and left its pipes held: its whole answer counts, and the next one goes out', async () => {
    const { remote, copy } = chat()
    ssh(frame('first ', 0, 12), 'exits')
    expect(await settled(remote.tick())).toBeUndefined()
    expect(copy()).toBe('first ')
    expect(heldStill()).toBe(true)
    ssh(frame('second', 6), 'lets go')
    await settled(remote.tick())
    expect(copy()).toBe('first second')
    expect(log).toEqual([])
})

test('T2075 an answer that is too long ends although its pipes stay held', async () => {
    const { remote, copy } = chat()
    ssh('head -c 270000000 /dev/zero', 'stays')
    expect(await settled(remote.tick())).toBeUndefined()
    expect(copy()).toBe('')
    expect(heldStill()).toBe(true)
    ssh(frame('caught up'), 'lets go')
    await settled(remote.tick())
    expect(copy()).toBe('caught up')
})

test('T2075 an answer already here when the app was too busy to read it in time is read', async () => {
    const { remote } = chat()
    ssh(`printf '%s shell\\n' "$mark"; : > "${root}/answered"`, 'stays')
    const asked = remote.shellInFront(host, 42)
    const until = Date.now() + SETTLES_WITHIN_MS
    while (!existsSync(join(root, 'answered')) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, TIMEOUT_MS)
    expect(await settled(asked)).toBe(true)
})

for (const then of ['stays', 'exits'] as const) {
    test(`T2075 the host's skills: an ssh that ${then} with its pipe held ends in time, and the menu can ask again`, async () => {
        let now = 0
        const commands = new RemoteCommands({ sshBinary: ssh('', then), controlDir: join(root, 'cm'), timeoutMs: TIMEOUT_MS, now: () => now })
        expect(await settled(commands.forHost(host))).toMatchObject({ commands: [], unavailable: expect.stringContaining('did not answer') })
        expect(heldStill()).toBe(true)
        ssh('', 'lets go')
        now += 60_000
        await settled(commands.forHost(host))
        expect(clients().length).toBe(2)
    })

    test(`T2075 a host's file: an ssh that ${then} with its pipe held ends when the phone goes away`, async () => {
        ssh('printf half', then)
        const gone = new AbortController()
        const asked = files().fetchPhone(sessionId, '~/report.md', gone.signal)
        await expect.poll(heldStill, { timeout: SETTLES_WITHIN_MS }).toBe(true)
        if (then === 'exits') await expect.poll(() => clients().some(isRunning), { timeout: SETTLES_WITHIN_MS }).toBe(false)
        gone.abort()
        expect(await settled(asked)).toEqual({ ok: false, reason: 'revoked' })
    })
}

test("T2075 a host's file: too long an answer with its pipe held is no answer", async () => {
    ssh('head -c 200000 /dev/zero', 'stays')
    expect(await settled(files().fetch(sessionId, '~/report.md'))).toMatchObject({ status: 'refused', reason: 'unreachable' })
    expect(heldStill()).toBe(true)
})

function files(): RemoteFiles {
    return new RemoteFiles({
        dir: join(root, 'files'), controlDir: join(root, 'cm'), sshBinary: join(root, 'ssh'),
        session: () => ({ host }),
        mentioned: async () => new Set(['~/report.md'])
    })
}
