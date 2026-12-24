import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ConversationService } from '../../src/main/ConversationService'
import { RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { BackgroundTaskReader } from '../../src/main/transcript/backgroundTasks'
import { sandbox } from './fixtures/fake-ssh-host'

/**
 * T1134 — a remote session's background list. Its copy here is one file per session, rewritten in
 * place when the agent moves to another conversation: the new conversation's tasks only, an append is
 * not read again, and a UTF-8 character cut by a read stays whole.
 */

const A = 'a50b5e3c-7000-4000-8000-00000000000a'
const B = 'a50b5e3c-7000-4000-8000-00000000000b'
const SID = 's1'

const now = Date.now()
const at = (minutes: number): string => new Date(now - minutes * 60_000).toISOString()

/** A `run_in_background` Bash call and its answer, as Claude Code records them. */
function launch(n: number, title: string, minutesAgo: number): string {
    return [
        { type: 'assistant', uuid: `0000000${n}-0000-4000-8000-000000000001`, timestamp: at(minutesAgo), message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: { command: 'npm run dev', description: title, run_in_background: true } }] } },
        { type: 'user', uuid: `0000000${n}-0000-4000-8000-000000000002`, timestamp: at(minutesAgo), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: 'started' }] }, toolUseResult: { backgroundTaskId: `bash_${n}` } }
    ].map((row) => JSON.stringify(row) + '\n').join('')
}

const talk = (n: number): string => JSON.stringify({ type: 'user', uuid: `1000000${n}-0000-4000-8000-000000000001`, timestamp: at(1), message: { role: 'user', content: 'word '.repeat(400) } }) + '\n'

/** A completed notification for a background shell. */
function notice(id: string, minutesAgo: number): string {
    const block = `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_${id}</tool-use-id>\n<status>completed</status>\n<summary>Background command finished</summary>\n<result>done</result>\n</task-notification>`
    return JSON.stringify({ type: 'user', timestamp: at(minutesAgo), message: { role: 'user', content: block } }) + '\n'
}

/** A valid transcript line of exactly `bytes` bytes (ASCII filler). */
function paddedLine(bytes: number, minutesAgo: number): string {
    const line = (filler: string): string => JSON.stringify({ type: 'user', timestamp: at(minutesAgo), message: { role: 'user', content: filler } }) + '\n'
    const empty = line('')
    const length = Buffer.byteLength(empty)
    if (bytes < length) throw new Error(`a line cannot be ${bytes} bytes`)
    const made = line('x'.repeat(bytes - length))
    if (Buffer.byteLength(made) !== bytes) throw new Error(`line length ${Buffer.byteLength(made)} != ${bytes}`)
    return made
}

/** A fake remote Claude session, its transcript copy, mirror and conversation service. */
async function remoteSetup(shells = 1) {
    const box = sandbox()
    const projects = join(box.home, '.claude/projects/p')
    const registry = join(box.home, '.claude/sessions')
    mkdirSync(projects, { recursive: true })
    mkdirSync(registry, { recursive: true })
    writeFileSync(join(box.bin, 'ps'), '#!/bin/sh\necho "20 1 20 20 claude"\n', { mode: 0o755 })
    const inConversation = (id: string): void => writeFileSync(join(registry, '20.json'), JSON.stringify({ sessionId: id }))
    let conversation: string | undefined
    const remote = new RemoteTranscripts({
        sessions: () => [{ sessionId: SID, pid: 20, target: { host: 'fakehost' } }],
        onConversation: (_, next) => { conversation = next?.id },
        dir: join(box.root, 'copies'), controlDir: join(box.root, 'cm'), sshBinary: join(box.bin, 'ssh')
    })
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 80, rows: 24 }), hasTerminal: () => true } as never)
    events.emit('created', SID, 80, 24)
    const rule = '─'.repeat(80)
    const counted = shells === 1 ? '1 shell' : `${shells} shells`
    events.emit('output', SID, `${rule}\r\n❯ \r\n${rule}\r\n  ⏵⏵ bypass permissions on · ${counted}\r\n`)
    await mirror.flush(SID)
    const service = new ConversationService({
        session: () => ({ cliToolName: 'claude', cliSessionId: conversation, remoteHost: 'fakehost' }),
        reader: new TranscriptReader({ claudeConfigDir: () => box.root, codexHome: () => box.root, pinnedFile: (id, key) => remote.fileFor(id, key) }),
        mirror, hasTerminal: () => true, writeInput: () => {}, type: async () => true, onChange: () => {}
    })
    return {
        box, projects, remote, service, inConversation,
        conversation: () => conversation,
        cleanup: () => rmSync(box.root, { recursive: true, force: true })
    }
}

function readerFile(name = 'copy.jsonl') {
    const root = mkdtempSync(join(tmpdir(), 'climanager-t1134-'))
    return { root, path: join(root, name), cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

const titles = (tasks: { title: string }[]): string[] => tasks.map((task) => task.title)

for (const opened of [false, true]) {
    test(`the background list after /clear on another Mac is the new conversation's (${opened ? 'the list was opened before /clear' : 'control: it was not'})`, async () => {
        const rig = await remoteSetup()
        try {
            writeFileSync(join(rig.projects, `${A}.jsonl`), launch(1, 'old conversation server', 30))
            rig.inConversation(A)
            await rig.remote.tick()
            if (opened) expect(titles((await rig.service.listBackgroundTasks(SID)).tasks)).toEqual(['old conversation server'])

            // /clear on the host: a new conversation starts a server of its own and goes on past the old one's length
            writeFileSync(join(rig.projects, `${B}.jsonl`), launch(2, 'new conversation server', 5) + talk(1) + talk(2))
            rig.inConversation(B)
            await rig.remote.tick()
            expect(rig.conversation()).toBe(B)
            const list = await rig.service.listBackgroundTasks(SID)
            expect(list.tasks.map((task) => `${task.title}: ${task.status}`)).toEqual(['new conversation server: running'])
            rig.service.forget(SID)
        } finally {
            rig.cleanup()
        }
    })
}

test('/resume back to the first conversation reads its tasks, not the conversation between', async () => {
    const rig = await remoteSetup()
    try {
        const first = join(rig.projects, `${A}.jsonl`)
        writeFileSync(first, launch(1, 'first conversation server', 30))
        rig.inConversation(A)
        await rig.remote.tick()
        expect(titles((await rig.service.listBackgroundTasks(SID)).tasks)).toEqual(['first conversation server'])

        writeFileSync(join(rig.projects, `${B}.jsonl`), launch(2, 'second conversation server', 5) + talk(1) + talk(2))
        rig.inConversation(B)
        await rig.remote.tick()
        expect(titles((await rig.service.listBackgroundTasks(SID)).tasks)).toEqual(['second conversation server'])

        // longer again than what was read of the second conversation: reading on from its end misses this head
        const secondReadLength = statSync(rig.remote.copyPath(SID)).size
        appendFileSync(first, talk(3) + talk(4) + talk(5))
        expect(statSync(first).size).toBeGreaterThan(secondReadLength)
        rig.inConversation(A)
        await rig.remote.tick()
        expect(rig.conversation()).toBe(A)
        expect(titles((await rig.service.listBackgroundTasks(SID)).tasks)).toEqual(['first conversation server'])
        rig.service.forget(SID)
    } finally {
        rig.cleanup()
    }
})

test('an append to a copy whose earlier bytes changed is read on, not read again', async () => {
    const rig = await remoteSetup(2)
    try {
        const hostFile = join(rig.projects, `${A}.jsonl`)
        writeFileSync(hostFile, launch(1, 'old conversation server', 30))
        rig.inConversation(A)
        await rig.remote.tick()
        expect(titles((await rig.service.listBackgroundTasks(SID)).tasks)).toEqual(['old conversation server'])

        const copy = remoteCopy(rig.remote)
        const before = readFileSync(copy, 'utf8')
        const titleAt = before.indexOf('old conversation server')
        expect(titleAt).toBeGreaterThan(-1)
        const titleEnd = Buffer.byteLength(before.slice(0, titleAt + 'old conversation server'.length))
        expect(Buffer.byteLength(before) - titleEnd).toBeGreaterThan(64)
        const changed = before.replace('old conversation server', 'OLD conversation server')
        expect(Buffer.byteLength(changed)).toBe(Buffer.byteLength(before))
        writeFileSync(copy, changed)

        appendFileSync(hostFile, launch(3, 'one more server', 4))
        await rig.remote.tick()
        expect(titles((await rig.service.listBackgroundTasks(SID)).tasks)).toEqual(['old conversation server', 'one more server'])
        rig.service.forget(SID)
    } finally {
        rig.cleanup()
    }
})

function remoteCopy(remote: RemoteTranscripts): string {
    return remote.copyPath(SID)
}

test('the same conversation rewritten in place and longer is read again', () => {
    const file = readerFile()
    try {
        const first = launch(1, 'first server', 30) + talk(1)
        const second = launch(2, 'second server', 5) + talk(1) + talk(2) + talk(3)
        expect(Buffer.byteLength(second)).toBeGreaterThan(Buffer.byteLength(first))
        expect(Buffer.byteLength(first)).toBeGreaterThan(Buffer.byteLength(launch(2, 'second server', 5)))
        writeFileSync(file.path, first)
        const ino = statSync(file.path).ino
        const reader = new BackgroundTaskReader()
        expect(titles(reader.read(file.path, now, A))).toEqual(['first server'])
        writeFileSync(file.path, second)
        expect(statSync(file.path).ino).toBe(ino)
        expect(titles(reader.read(file.path, now, A))).toEqual(['second server'])
    } finally {
        file.cleanup()
    }
})

test('the same conversation rewritten in place with the same byte length is read again', () => {
    const file = readerFile()
    try {
        const first = launch(5, 'first task', 10)
        const second = launch(6, 'other task', 10)
        expect(Buffer.byteLength(second)).toBe(Buffer.byteLength(first))
        writeFileSync(file.path, first)
        const ino = statSync(file.path).ino
        const reader = new BackgroundTaskReader()
        expect(titles(reader.read(file.path, now, A))).toEqual(['first task'])
        writeFileSync(file.path, second)
        expect(statSync(file.path).ino).toBe(ino)
        expect(titles(reader.read(file.path, now, A))).toEqual(['other task'])
    } finally {
        file.cleanup()
    }
})

test('another conversation is read again even when the mark bytes are the same', () => {
    const file = readerFile()
    try {
        const firstLaunch = launch(1, 'first conversation server', 20)
        const secondLaunch = launch(2, 'other conversation server', 20)
        expect(Buffer.byteLength(secondLaunch)).toBe(Buffer.byteLength(firstLaunch))
        const tail = paddedLine(100, 3)
        const first = firstLaunch + tail
        const second = secondLaunch + tail + talk(4) + talk(5)
        const length = Buffer.byteLength(first)
        expect(Buffer.byteLength(second)).toBeGreaterThan(length)
        expect(second.slice(length - 64, length)).toBe(first.slice(-64))
        writeFileSync(file.path, first)
        const reader = new BackgroundTaskReader()
        expect(titles(reader.read(file.path, now, A))).toEqual(['first conversation server'])
        writeFileSync(file.path, second)
        expect(titles(reader.read(file.path, now, B))).toEqual(['other conversation server'])
    } finally {
        file.cleanup()
    }
})

test('a Hangul title cut at any byte stays whole when the rest arrives', () => {
    const file = readerFile()
    try {
        const title = '한글 제목 서버'
        const whole = Buffer.from(launch(7, title, 8), 'utf8')
        const start = whole.indexOf(Buffer.from(title, 'utf8'))
        const end = start + Buffer.byteLength(title)
        expect(start).toBeGreaterThan(-1)
        for (let cut = start + 1; cut < end; cut++) {
            const path = join(file.root, `hangul-${cut}.jsonl`)
            writeFileSync(path, whole.subarray(0, cut))
            const reader = new BackgroundTaskReader()
            reader.read(path, now, A)
            appendFileSync(path, whole.subarray(cut))
            expect(titles(reader.read(path, now, A)), `cut at byte ${cut}`).toEqual([title])
        }
    } finally {
        file.cleanup()
    }
})

test('a partial appended line does not lose a launch, and its later end ends it', () => {
    const file = readerFile()
    try {
        writeFileSync(file.path, launch(1, 'kept server', 30))
        const reader = new BackgroundTaskReader()
        expect(reader.read(file.path, now, A).map((task) => `${task.title}: ${task.status}`)).toEqual(['kept server: running'])
        const end = Buffer.from(notice('bash_1', 2), 'utf8')
        const cut = Math.floor(end.length / 2)
        appendFileSync(file.path, end.subarray(0, cut))
        expect(reader.read(file.path, now, A).map((task) => `${task.title}: ${task.status}`)).toEqual(['kept server: running'])
        appendFileSync(file.path, end.subarray(cut))
        expect(reader.read(file.path, now, A).map((task) => `${task.title}: ${task.status}`)).toEqual(['kept server: completed'])
    } finally {
        file.cleanup()
    }
})
