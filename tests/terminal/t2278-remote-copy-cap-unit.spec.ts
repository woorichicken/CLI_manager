import { test, expect } from '@playwright/test'
import fs, { appendFileSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'fs'
import { join } from 'path'
import { parseRemoteSync, RemoteTranscripts, type RemoteTranscriptsDeps } from '../../src/main/RemoteTranscripts'
import { MAX_FIRST_READ_BYTES, TranscriptReader } from '../../src/main/TranscriptReader'
import { BackgroundTaskReader } from '../../src/main/transcript/backgroundTasks'
import { sandbox } from './fixtures/fake-ssh-host'
import { removeFolder } from './fixtures/remove-folder'
import { slowHost } from './fixtures/slow-host'

/**
 * T2278 — the copies of other Macs' conversations were whole and only grew (11 GB on one Mac, the largest 1 GB).
 * Now a copy takes about 32 MB of the disk at most and the Chat shows what it showed. Real RemoteTranscripts, the scripts it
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
            isHeld: (sessionId) => reader.holds(sessionId),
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

test('T2278 a copy an earlier version left whole shrinks, shows the same and is gone on with', async () => {
    const host = setup(true, conversation(0, exchangesOf(60 * MB)))
    try {
        mkdirSync(host.copies, { recursive: true })
        writeFileSync(host.copy, readFileSync(host.source))
        const before = host.shownOf(host.copy)
        appendFileSync(host.source, exchange(5_000, 600))
        for (const start of ['first', 'second']) {
            host.open()
            await host.follow()
            expect(onDisk(host.copy), `disk after the ${start} start`).toBeLessThan(COPY_LIMIT + BLOCKS)
            expect(host.receivedBytes(), 'nothing of it comes again').toBeLessThan(OVERHEAD)
            expect(statSync(host.copy).size).toBe(statSync(host.source).size)
            expect(host.shownOf(host.copy)).toEqual(host.shownOf(host.source))
        }
        expect(host.shownOf(host.copy)!.turns).toEqual(expect.arrayContaining(before!.turns.slice(-20)))
    } finally {
        await host.remove()
    }
})

test('T2278 a copy of a session whose Mac is not connected shrinks too', async () => {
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
            expect(statSync(remote.copyPath(sessionId)).mode & 0o777).toBe(0o600)
            expect(statSync(remote.copyPath(sessionId)).size).toBe(Buffer.byteLength(text))
        }
    } finally {
        await host.remove()
    }
})

test('T2278 an open Chat keeps every turn it holds, with what «Show all» reads, and the copy shrinks once it is closed', async () => {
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

test('T2278 a Chat opened while the end is still coming shows whole turns only, and says that there is more before', async () => {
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

test('T2278 a conversation of up to 16 MB is whole', async () => {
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

test('T2278 a conversation nobody reads grows by 100 MB: the copy never takes much more than the limit', async () => {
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

test('T2278 a shrunk copy waits beside an empty Chat while nothing runs there, and goes on without coming again', async () => {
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

test('T2278 another long conversation in the same session: nothing of the one before is shown, nor kept on the disk', async () => {
    const host = setup(true, conversation(0, exchangesOf(10 * MB)))
    const next = id(2278)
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

test('T2278 an end that was still coming when the app was killed is right in the end', async () => {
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

for (const [what, written] of [['at once', 0], ['after 5 MB', 5 * MB]] as const) {
    test(`T2278 a disk that is full while a copy shrinks (${what}): the copy stays as it was, and shrinks later`, async () => {
        const host = setup(true, conversation(0, exchangesOf(60 * MB)))
        const real = fs.writeSync
        try {
            mkdirSync(host.copies, { recursive: true })
            const whole = readFileSync(host.source)
            writeFileSync(host.copy, whole)
            const remote = host.open()
            host.speed({ bytesPerSecond: 1, silent: true })
            let left: number = written
            const full = (fd: number, bytes: Buffer, from = 0, count = bytes.length, position?: number): number => {
                if (count < MB) return real(fd, bytes, from, count, position)
                if (!left) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
                const some = Math.min(left, count)
                left -= some
                return real(fd, bytes, from, some, position)
            }
            fs.writeSync = full as typeof fs.writeSync
            void remote.tick()
            fs.writeSync = real
            expect(readFileSync(host.copy).equals(whole)).toBe(true)
            expect(readdirSync(host.copies), 'nothing half written stays').toEqual([`${host.sid}.jsonl`])

            void host.open().tick()
            expect(onDisk(host.copy)).toBeLessThan(COPY_LIMIT + BLOCKS)
            expect(host.shownOf(host.copy)).toEqual(host.shownOf(host.source))
        } finally {
            fs.writeSync = real
            await host.remove()
        }
    })
}

test('T2278 what a killed app left of a shrink goes at the next start, and the copy is still whole', async () => {
    const host = setup(true, conversation(0, exchangesOf(20 * MB)))
    try {
        mkdirSync(host.copies, { recursive: true })
        writeFileSync(host.copy, readFileSync(host.source))
        writeFileSync(`${host.copy}.cut`, 'half')
        const remote = host.open()
        remote.start()
        remote.stop()
        expect(readdirSync(host.copies)).toEqual([`${host.sid}.jsonl`])
        expect(readFileSync(host.copy).equals(readFileSync(host.source))).toBe(true)
    } finally {
        await host.remove()
    }
})

test('T2278 «Show all» of the first record after the hole, and of one that is not there: the hole is not read', async () => {
    const host = setup()
    const file = join(host.box.root, 'hole.jsonl')
    const hole = 400 * MB
    const reader = new TranscriptReader({ claudeConfigDir: () => '', codexHome: () => '', pinnedFile: () => file })
    const rows = conversation(1, 20).split('\n')
    // the first record of the file is the tool's output
    const text = rows.slice(2).join('\n')
    writeFileSync(file, '')
    const fd = openSync(file, 'r+')
    fs.writeSync(fd, text, hole)
    closeSync(fd)
    const concat = Buffer.concat
    let joined = 0
    try {
        expect(reader.read('k', 'claude', id(0))).not.toBeNull()
        Buffer.concat = ((list: readonly Uint8Array[], length?: number) => {
            const all = concat(list, length)
            joined = Math.max(joined, all.length)
            return all
        }) as typeof Buffer.concat
        expect(await reader.toolOutput('k', 'toolu_1')).toMatch(/^1:대화.*:1$/)
        expect(await reader.toolOutput('k', 'toolu_19')).toMatch(/^19:/)
        expect(await reader.toolOutput('k', 'toolu_404')).toBeNull()
        expect(joined, 'bytes put together at once').toBeLessThan(9 * MB)
    } finally {
        Buffer.concat = concat
        await host.remove()
    }
})

test('T2278 zeros in the middle of a log (the power went) do not hide what is before them', async () => {
    const host = setup()
    const file = join(host.box.root, 'zeros.jsonl')
    const reader = new TranscriptReader({ claudeConfigDir: () => '', codexHome: () => '', pinnedFile: () => file })
    try {
        writeFileSync(file, Buffer.concat([Buffer.from(conversation(0, 10)), Buffer.alloc(4096), Buffer.from(`\n${conversation(10, 20)}`)]))
        expect(reader.read('k', 'claude', id(0))).toMatchObject({ truncated: false })
        expect(await reader.toolOutput('k', 'toolu_2')).toMatch(/^2:/)
    } finally {
        await host.remove()
    }
})

test('T2278 Work reading in pieces while the copy grows and shrinks gives the turns of one file, each once', async () => {
    const all = exchangesOf(40 * MB)
    const host = setup(true, conversation(0, all))
    try {
        mkdirSync(host.copies, { recursive: true })
        writeFileSync(host.copy, readFileSync(host.source))
        const remote = host.open()
        const { id: key } = host.conversation(0)
        const reads = host.reader.workReads(host.sid, 'claude', key)
        const last = (async () => {
            let read
            for (let next = await reads.next(); !next.done; next = await reads.next('full')) read = next.value
            return read!
        })()
        for (let n = 0; n < 6; n++) await new Promise((done) => setImmediate(done))
        appendFileSync(host.copy, conversation(all, all + 15))
        remote.remember(host.sid, host.conversation(0))
        void remote.tick()
        expect(onDisk(host.copy), 'cut while Work reads').toBeLessThan(COPY_LIMIT)
        const asks = (await last).turns.filter((turn) => turn.role === 'user').map((turn) => turn.parts.map((part) => part.kind === 'text' ? part.text : '').join(''))
        const real = host.shownOf(host.copy)!.turns.filter((turn) => turn.role === 'user').map((turn) => turn.parts.map((part) => part.kind === 'text' ? part.text : '').join(''))
        expect(asks).toEqual(real)
    } finally {
        await host.remove()
    }
})

for (const shrinks of [false, true]) {
    test(`T2278 Work ends also when its file is replaced again and again (${shrinks ? 'each time by a shorter copy' : 'by the same words'})`, async () => {
        const host = setup()
        const file = join(host.box.root, 'replaced.jsonl')
        const text = Buffer.from(conversation(0, 20))
        const reader = new TranscriptReader({ claudeConfigDir: () => '', codexHome: () => '', pinnedFile: () => file })
        let from = 0
        const replace = (): void => {
            const fd = openSync(`${file}.next`, 'w')
            fs.writeSync(fd, text, from, text.length - from, from)
            closeSync(fd)
            renameSync(`${file}.next`, file)
            if (shrinks && from < text.length / 2) from += 100_000
        }
        try {
            replace()
            const all = host.shownOf(file)!.turns
            let read
            const work = (async () => {
                for await (const next of reader.workReads('k', 'claude', id(0))) read = next
            })()
            let isDone = false
            void work.finally(() => { isDone = true })
            const began = Date.now()
            while (!isDone && Date.now() - began < 5_000) {
                replace()
                await new Promise((done) => setImmediate(done))
            }
            expect(isDone, 'it ended while the file was still being replaced').toBe(true)
            const { turns, complete } = read!
            expect(complete).toBe(true)
            expect(turns.slice(-10), 'the newest turns, whole').toEqual(all.slice(-10))
            if (!shrinks) expect(turns).toEqual(all)
        } finally {
            await host.remove()
        }
    })
}

test('T2278 the background list is the same after the copy shrank, each task once', async () => {
    const task = (n: number): string => [
        { type: 'assistant', uuid: id(90_000 + n * 2), timestamp: at(n), message: { role: 'assistant', content: [{ type: 'tool_use', id: `bg_${n}`, name: 'Bash', input: { command: 'serve', description: `server ${n}`, run_in_background: true } }] } },
        { type: 'user', uuid: id(90_001 + n * 2), timestamp: at(n), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `bg_${n}`, content: 'started' }] }, toolUseResult: { backgroundTaskId: `bash_${n}` } }
    ].map((row) => JSON.stringify(row) + '\n').join('')
    const host = setup(true, '')
    try {
        mkdirSync(host.copies, { recursive: true })
        const begun = conversation(0, exchangesOf(30 * MB)) + task(1)
        writeFileSync(host.copy, begun)
        const remote = host.open()
        const list = new BackgroundTaskReader()
        const titles = () => list.read(host.copy, Date.parse(at(100)), host.conversation(0).id).map(({ title }) => title)
        expect(titles()).toEqual(['server 1'])
        appendFileSync(host.copy, conversation(1_000, 1_000 + exchangesOf(14 * MB)) + task(2))
        expect(titles()).toEqual(['server 1', 'server 2'])
        appendFileSync(host.copy, conversation(2_000, 2_000 + exchangesOf(6 * MB)) + task(3))
        void remote.tick()
        expect(onDisk(host.copy)).toBeLessThan(COPY_LIMIT)
        expect(titles()).toEqual(['server 1', 'server 2', 'server 3'])
    } finally {
        await host.remove()
    }
})

test('T2278 a Codex session\'s folder is the one the host names, also when the copy has no first line', async () => {
    const box = sandbox()
    const key = 'a50b5e3c-7000-4000-8000-000000002278'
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

test('T2278 an OpenCode snapshot is never cut: it is one value, read whole', async () => {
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

test('T2278 an answer says when it starts in the middle; older headers read as before', () => {
    const key = 'a50b5e3c-7000-4000-8000-000000002278'
    const read = (header: string) => parseRemoteSync(Buffer.from(`MARK\n@@ s ${header}\nabc`), 'MARK')[0]
    expect(read(`claude ${key} 100 50 3 1a2b tail`)).toMatchObject({ offset: 50, version: '1a2b', fromTail: true })
    expect(read(`claude ${key} 100 50 3 tail`)).toMatchObject({ offset: 50, fromTail: true })
    expect(read(`claude ${key} 100 50 3 1a2b`).fromTail).toBeUndefined()
    expect(read(`codex ${key} 100 50 3 1a2b 2f61 cwd=2f62 tail exit=7`)).toMatchObject({ codexHome: '/a', codexCwd: '/b', fromTail: true, exitCode: 7 })
    expect(read(`codex ${key} 100 50 3 1a2b 2f61`)).toMatchObject({ codexHome: '/a' })
})
