import { test, expect } from '@playwright/test'
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, truncateSync, writeFileSync } from 'fs'
import { join } from 'path'
import { parseRemoteSync, RemoteTranscripts, type RemoteTranscriptsDeps } from '../../src/main/RemoteTranscripts'
import { MAX_FIRST_READ_BYTES, TranscriptReader } from '../../src/main/TranscriptReader'
import { sandbox } from './fixtures/fake-ssh-host'
import { removeFolder } from './fixtures/remove-folder'
import { slowHost } from './fixtures/slow-host'

/**
 * T2278–T2285 — the copies of other Macs' conversations were whole and only grew (11 GB on one Mac, the largest 1 GB).
 * Now a copy takes at most 32 MB of the disk and the Chat shows what it showed. Real RemoteTranscripts, the scripts it
 * sends and the Chat's reader, a fake ssh. Electron-less.
 */

const MB = 1024 * 1024
const COPY_LIMIT = 32 * MB
/** The disk counts in blocks, and a copy may have grown by an answer since it was last looked at. */
const BLOCKS = 64 * 1024
const OVERHEAD = 256 * 1024
const ROW_BYTES = 200 * 1024

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = (n: number): string => new Date(Date.UTC(2027, 0, 1) + n * 1000).toISOString()

/** Question `n` and its answer, with a tool whose output the Chat cuts; 대화 makes lines of more bytes than letters. */
function exchange(n: number, bytes = ROW_BYTES): string {
    const row = (step: number, type: string, content: unknown): string => JSON.stringify({
        type, uuid: id(n * 4 + step), parentUuid: n * 4 + step ? id(n * 4 + step - 1) : null, timestamp: at(n * 4 + step), message: { role: type, content }
    }) + '\n'
    return row(0, 'user', `질문 ${n}`)
        + row(1, 'assistant', [{ type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: { command: `echo ${n}` } }])
        + row(2, 'user', [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: `${n}:${'대화'.repeat(bytes / 6)}:${n}` }])
        + row(3, 'assistant', [{ type: 'text', text: `답 ${n}` }])
}

const conversation = (from: number, to: number): string => Array.from({ length: to - from }, (_, i) => exchange(from + i)).join('')
/** Exchanges that make up `bytes`. */
const exchangesOf = (bytes: number): number => Math.ceil(bytes / exchange(0).length * exchange(0).length / Buffer.byteLength(exchange(0)))

const onDisk = (file: string): number => statSync(file).blocks * 512

function lastBytes(file: string, count: number): Buffer {
    const { size } = statSync(file)
    const bytes = Buffer.alloc(Math.min(count, size))
    const fd = openSync(file, 'r')
    try {
        readSync(fd, bytes, 0, bytes.length, size - bytes.length)
    } finally {
        closeSync(fd)
    }
    return bytes
}

function setup(python = true, text = '') {
    const host = slowHost(1, 0, python)
    host.speed({ bytesPerSecond: 2000 * MB })
    const source = host.transcript(0)
    writeFileSync(source, text)
    const sid = host.ids[0]
    const copies = join(host.box.root, 'copies')
    let remote: RemoteTranscripts
    const reader = new TranscriptReader({ claudeConfigDir: () => '', codexHome: () => '', pinnedFile: (conversationId, key) => remote.fileFor(conversationId, key) })
    const open = (): RemoteTranscripts => {
        const deps: RemoteTranscriptsDeps = {
            sessions: () => host.sessions(),
            onConversation: (sessionId, found) => remote.remember(sessionId, found),
            readsFrom: (sessionId) => reader.readsFrom(sessionId),
            dir: copies, controlDir: join(host.box.root, 'cm'), sshBinary: join(host.box.bin, 'slow-ssh')
        }
        remote = new RemoteTranscripts(deps)
        remote.remember(sid, host.conversation(0))
        return remote
    }
    const copy = join(copies, `${sid}.jsonl`)
    const chat = () => reader.read(sid, 'claude', host.conversation(0).id)
    /** What a Chat opened now shows of `file`. */
    const shownOf = (file: string) => new TranscriptReader({ claudeConfigDir: () => '', codexHome: () => '', pinnedFile: () => file })
        .read(sid, 'claude', host.conversation(0).id)
    const follow = async (most = 40): Promise<number> => {
        let n = 0
        do {
            await remote.tick()
            n++
        } while (!remote.isCurrent(sid) && n < most)
        return n
    }
    return { ...host, source, sid, copy, copies, reader, open, chat, shownOf, follow, registryFile: join(host.registry, '1000.json') }
}

for (const python of [true, false]) {
    const who = python ? 'python' : 'the plain shell'
    test(`T2278 a long conversation comes from its last 16 MB, and the Chat shows what it showed (${who})`, async () => {
        const host = setup(python, conversation(0, exchangesOf(60 * MB)))
        try {
            host.open()
            await host.follow()
            const { size } = statSync(host.source)
            expect.soft(host.receivedBytes(), 'bytes sent').toBeLessThan(MAX_FIRST_READ_BYTES + OVERHEAD)
            expect.soft(onDisk(host.copy), 'disk').toBeLessThan(COPY_LIMIT + BLOCKS)
            expect(statSync(host.copy).size, 'a byte stands where it stands on the host').toBe(size)
            expect(lastBytes(host.copy, MAX_FIRST_READ_BYTES).equals(lastBytes(host.source, MAX_FIRST_READ_BYTES))).toBe(true)
            expect(host.shownOf(host.copy)).toEqual(host.shownOf(host.source))
            expect(host.shownOf(host.copy)!.truncated).toBe(true)

            const before = host.receivedBytes()
            appendFileSync(host.source, exchange(5_000, 600))
            await host.follow()
            expect(host.receivedBytes() - before, 'only what is new').toBeLessThan(OVERHEAD)
            expect(host.chat()!.turns.at(-1)).toEqual(host.shownOf(host.source)!.turns.at(-1))
        } finally {
            await host.remove()
        }
    })
}

test('T2279 a copy an earlier version left whole shrinks, shows the same and is gone on with', async () => {
    const host = setup(true, conversation(0, exchangesOf(60 * MB)))
    try {
        mkdirSync(host.copies, { recursive: true })
        writeFileSync(host.copy, readFileSync(host.source))
        const before = host.shownOf(host.copy)
        const inode = statSync(host.copy).ino
        appendFileSync(host.source, exchange(5_000, 600))
        for (const start of ['first', 'second']) {
            host.open()
            await host.follow()
            expect(onDisk(host.copy), `disk after the ${start} start`).toBeLessThan(COPY_LIMIT + BLOCKS)
            expect(host.receivedBytes(), 'nothing of it comes again').toBeLessThan(OVERHEAD)
            expect(statSync(host.copy).size).toBe(statSync(host.source).size)
            expect(host.shownOf(host.copy)).toEqual(host.shownOf(host.source))
        }
        expect(statSync(host.copy).ino, 'the same file: a Chat reading it goes on').toBe(inode)
        expect(host.shownOf(host.copy)!.turns).toEqual(expect.arrayContaining(before!.turns.slice(-20)))
    } finally {
        await host.remove()
    }
})

test('T2279 a copy of a session whose Mac is not connected shrinks too', async () => {
    const host = setup()
    const remote = new RemoteTranscripts({
        sessions: () => [], onConversation: () => undefined, dir: host.copies, controlDir: join(host.box.root, 'cm'), sshBinary: join(host.box.bin, 'slow-ssh')
    })
    try {
        mkdirSync(host.copies, { recursive: true })
        const text = conversation(0, exchangesOf(50 * MB))
        for (const sessionId of ['a', 'b', 'c']) {
            remote.remember(sessionId, host.conversation(0))
            writeFileSync(remote.copyPath(sessionId), text)
        }
        for (let n = 0; n < 4; n++) await remote.tick()
        for (const sessionId of ['a', 'b', 'c']) {
            expect(onDisk(remote.copyPath(sessionId)), sessionId).toBeLessThan(COPY_LIMIT + BLOCKS)
            expect(statSync(remote.copyPath(sessionId)).size).toBe(Buffer.byteLength(text))
        }
    } finally {
        await host.remove()
    }
})

test('T2280 an open Chat keeps every turn it holds, with what «Show all» reads, and the copy shrinks once it is closed', async () => {
    const host = setup(true, conversation(0, 10))
    try {
        host.open()
        await host.follow()
        expect(host.chat()).toMatchObject({ truncated: false })
        const all = exchangesOf(50 * MB)
        for (let from = 10; from < all; from += 40) {
            appendFileSync(host.source, conversation(from, Math.min(all, from + 40)))
            await host.follow()
            host.chat()
        }
        const held = host.chat()!
        expect(held.turns.filter((turn) => turn.role === 'user')).toHaveLength(all)
        expect(held.truncated).toBe(false)
        expect(await host.reader.toolOutput(host.sid, 'toolu_0')).toMatch(/^0:대화.*:0$/)

        host.reader.forget(host.sid)
        for (let n = 0; n < 3; n++) await host.follow()
        expect(onDisk(host.copy)).toBeLessThan(COPY_LIMIT + BLOCKS)
        expect(host.chat()).toEqual(host.shownOf(host.source))
    } finally {
        await host.remove()
    }
})

test('T2281 a Chat opened while the end is still coming shows whole turns only, and says that there is more before', async () => {
    const host = setup(true, conversation(0, exchangesOf(18 * MB)))
    try {
        const remote = host.open()
        await remote.tick()
        expect(statSync(host.copy).size).toBeLessThan(statSync(host.source).size)
        expect(host.chat()!.truncated, 'the front is not there').toBe(true)
        await host.follow()
        const { turns } = host.chat()!
        const real = host.shownOf(host.source)!.turns
        expect(turns.at(-1)).toEqual(real.at(-1))
        expect(turns.slice(-50)).toEqual(real.slice(-50))
        for (const turn of turns) for (const part of turn.parts) expect(JSON.stringify(part)).not.toContain('\\u0000')
    } finally {
        await host.remove()
    }
})

test('T2281 a conversation of up to 16 MB is whole', async () => {
    const text = conversation(0, exchangesOf(15 * MB))
    const host = setup(true, text)
    try {
        host.open()
        await host.follow()
        expect(readFileSync(host.copy, 'utf8') === text).toBe(true)
        expect(host.chat()).toMatchObject({ truncated: false })
    } finally {
        await host.remove()
    }
})

test('T2282 a conversation nobody reads grows by 100 MB: the copy never takes much more than the limit', async () => {
    const host = setup(true, conversation(0, 5))
    try {
        host.open()
        await host.follow()
        let most = 0
        const step = exchangesOf(4 * MB)
        for (let from = 5; from < 5 + 25 * step; from += step) {
            appendFileSync(host.source, conversation(from, from + step))
            await host.follow()
            most = Math.max(most, onDisk(host.copy))
        }
        expect(statSync(host.copy).size).toBeGreaterThan(95 * MB)
        expect(most).toBeLessThan(COPY_LIMIT + step * Buffer.byteLength(exchange(0)) + BLOCKS)
        expect(host.shownOf(host.copy)).toEqual(host.shownOf(host.source))
    } finally {
        await host.remove()
    }
})

test('T2283 a shrunk copy waits beside an empty Chat while nothing runs there, and goes on without coming again', async () => {
    const host = setup(true, conversation(0, exchangesOf(40 * MB)))
    try {
        host.open()
        await host.follow()
        const entry = readFileSync(host.registryFile, 'utf8')
        const before = host.receivedBytes()
        rmSync(host.registryFile)
        await host.follow(2)
        writeFileSync(host.registryFile, entry)
        appendFileSync(host.source, exchange(5_000, 600))
        await host.follow()
        await host.follow()
        expect(host.receivedBytes() - before).toBeLessThan(OVERHEAD)
        expect(host.shownOf(host.copy)).toEqual(host.shownOf(host.source))
        expect(onDisk(host.copy)).toBeLessThan(COPY_LIMIT + BLOCKS)
    } finally {
        await host.remove()
    }
})

test('T2283 another long conversation in the same session: nothing of the one before is shown, nor kept on the disk', async () => {
    const host = setup(true, conversation(0, exchangesOf(10 * MB)))
    const next = id(2283)
    try {
        host.open()
        await host.follow()
        writeFileSync(join(host.source, '..', `${next}.jsonl`), conversation(1_000, 1_000 + exchangesOf(18 * MB)))
        writeFileSync(host.registryFile, JSON.stringify({ sessionId: next, entrypoint: 'cli' }))
        const asked = () => host.reader.read(host.sid, 'claude', next)
        for (let n = 0; n < 12; n++) {
            await host.follow(1)
            const said = asked()!.turns.flatMap((turn) => turn.parts).flatMap((part) => part.kind === 'text' ? [Number(part.text.replace(/\D/g, ''))] : [])
            expect(said.filter((number) => number < 1_000), `after request ${n + 1}`).toEqual([])
        }
        expect(asked()!.turns.at(-1)!.parts.at(-1)).toMatchObject({ text: `답 ${999 + exchangesOf(18 * MB)}` })
        expect(onDisk(host.copy)).toBeLessThan(19 * MB)
    } finally {
        await host.remove()
    }
})

test('T2283 a shrink that was cut short (the app was killed) ends with the right words', async () => {
    const host = setup(true, conversation(0, exchangesOf(60 * MB)))
    try {
        mkdirSync(host.copies, { recursive: true })
        const whole = readFileSync(host.source)
        for (const written of [0, 1000, 5 * MB]) {
            writeFileSync(host.copy, '')
            const from = whole.length - MAX_FIRST_READ_BYTES
            if (written) {
                truncateSync(host.copy, from)
                appendFileSync(host.copy, whole.subarray(from, from + written))
            }
            host.open()
            await host.follow()
            expect(host.shownOf(host.copy), `${written} bytes written`).toEqual(host.shownOf(host.source))
        }
    } finally {
        await host.remove()
    }
})

test('T2284 a Codex session\'s folder is the one the host names, also when the copy has no first line', async () => {
    const box = sandbox()
    const key = 'a50b5e3c-7000-4000-8000-000000002284'
    const folder = join(box.home, '.codex/sessions/2027/01/02')
    const log = join(folder, `rollout-2027-01-02T00-00-00-${key}.jsonl`)
    const cwd = '/work/한글 폴더\n둘째 줄'
    const remote = new RemoteTranscripts({
        sessions: () => [{ sessionId: 's', pid: 20, target: { host: 'fakehost' } }],
        onConversation: () => undefined,
        dir: join(box.root, 'copies'), controlDir: join(box.root, 'cm'), sshBinary: join(box.bin, 'ssh')
    })
    const write = (at: string | number): void => writeFileSync(log, JSON.stringify({ type: 'session_meta', payload: { id: key, cwd: at, source: 'cli', originator: 'codex-tui' } }) + '\n'
        + `${JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'x'.repeat(MB) } })}\n`.repeat(20))
    try {
        mkdirSync(folder, { recursive: true })
        write(cwd)
        writeFileSync(join(box.bin, 'ps'), '#!/bin/sh\necho "20 1 20 20 codex"\n', { mode: 0o755 })
        writeFileSync(join(box.bin, 'lsof'), `#!/bin/sh\nprintf 'p20\\nfcwd\\nn/\\nf9\\nn${log}\\n'\n`, { mode: 0o755 })
        expect(remote.codexCwdOf('s')).toBeUndefined()
        await remote.tick()
        expect(remote.codexCwdOf('s')).toBe(cwd)
        expect(remote.codexHomeOf('s')).toBe(join(box.home, '.codex'))
        expect(readFileSync(remote.copyPath('s')).includes('session_meta')).toBe(false)
        write(7)
        await remote.tick()
        expect(remote.codexCwdOf('s'), 'not a folder').toBeUndefined()
        remote.forget('s')
        expect(remote.codexCwdOf('s')).toBeUndefined()
    } finally {
        await removeFolder(box.root)
    }
})

test('T2285 an OpenCode snapshot is never cut: it is one value, read whole', async () => {
    const box = sandbox()
    const remote = new RemoteTranscripts({
        sessions: () => [], onConversation: () => undefined, dir: join(box.root, 'copies'), controlDir: join(box.root, 'cm'), sshBinary: join(box.bin, 'ssh')
    })
    try {
        mkdirSync(join(box.root, 'copies'), { recursive: true })
        remote.remember('s', { agent: 'opencode', id: 'ses_remote' })
        const snapshot = JSON.stringify(['ses_remote', [['msg', { text: 'x'.repeat(50 * MB) }, [], null, 1]]])
        writeFileSync(remote.copyPath('s'), snapshot)
        await remote.tick()
        expect(readFileSync(remote.copyPath('s'), 'utf8') === snapshot).toBe(true)
    } finally {
        await removeFolder(box.root)
    }
})

test('T2285 an answer says when it starts in the middle; older headers read as before', () => {
    const key = 'a50b5e3c-7000-4000-8000-000000002285'
    const read = (header: string) => parseRemoteSync(Buffer.from(`MARK\n@@ s ${header}\nabc`), 'MARK')[0]
    expect(read(`claude ${key} 100 50 3 1a2b tail`)).toMatchObject({ offset: 50, version: '1a2b', fromTail: true })
    expect(read(`claude ${key} 100 50 3 tail`)).toMatchObject({ offset: 50, fromTail: true })
    expect(read(`claude ${key} 100 50 3 1a2b`).fromTail).toBeUndefined()
    expect(read(`codex ${key} 100 50 3 1a2b 2f61 cwd=2f62 tail exit=7`)).toMatchObject({ codexHome: '/a', codexCwd: '/b', fromTail: true, exitCode: 7 })
    expect(read(`codex ${key} 100 50 3 1a2b 2f61`)).toMatchObject({ codexHome: '/a' })
})
