import { test, expect } from '@playwright/test'
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { sandbox } from './fixtures/fake-ssh-host'

/**
 * T1010 — remote Chat copies over a slow line with many sessions on one host (2026-12-24: 48 sessions at 1.2 MB/s never
 * got past the first request). The ssh here passes the host's answer on at a given speed. Electron-less.
 */

const MB = 1024 * 1024
const line = (session: number, n: number, bytes: number): string => JSON.stringify({ session, n, text: String.fromCharCode(97 + (n % 26)).repeat(bytes) }) + '\n'
const uuid = (n: number): string => `a50b5e3c-7000-4000-8000-${String(n).padStart(12, '0')}`

interface Line { bytesPerSecond: number; cutAfter?: number }

function slowHost(count: number, bytesEach: number, python: boolean) {
    const box = sandbox()
    const registry = join(box.home, '.claude/sessions')
    const project = join(box.home, '.claude/projects/p')
    mkdirSync(registry, { recursive: true })
    mkdirSync(project, { recursive: true })
    const ids = Array.from({ length: count }, (_, n) => `s${n}`)
    const transcript = (n: number): string => join(project, `${uuid(n)}.jsonl`)
    const conversation = (n: number) => ({ agent: 'claude' as const, id: uuid(n) })
    ids.forEach((_, n) => {
        writeFileSync(join(registry, `${1000 + n}.json`), JSON.stringify({ sessionId: uuid(n), entrypoint: 'cli' }))
        writeFileSync(transcript(n), Array.from({ length: Math.ceil(bytesEach / 8192) }, (_, i) => line(n, i, 8192)).join(''))
    })
    const all = ids.map((_, n) => 1000 + n)
    writeFileSync(join(box.bin, 'ps'), `#!/bin/sh\ncase "$*" in *args=*) cat <<'END'\n${all.map((pid) => `${pid} 1 ${pid} ${pid} claude`).join('\n')}\nEND\n;; *) cat <<'END'\n${all.map((pid) => `${pid} 1`).join('\n')}\nEND\n;; esac\n`, { mode: 0o755 })
    writeFileSync(join(box.bin, 'lsof'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    if (!python) writeFileSync(join(box.bin, 'python3'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })

    const settings = join(box.root, 'line.json')
    const received = join(box.root, 'received')
    const ssh = join(box.bin, 'slow-ssh')
    const speed = (value: Line): void => writeFileSync(settings, JSON.stringify(value))
    writeFileSync(received, '')
    writeFileSync(ssh, `#!${process.execPath}
const { spawn } = require('child_process'), fs = require('fs')
const { bytesPerSecond, cutAfter = Infinity } = JSON.parse(fs.readFileSync(${JSON.stringify(settings)}, 'utf8'))
const child = spawn(${JSON.stringify(join(box.bin, 'ssh'))}, process.argv.slice(2), { stdio: ['ignore', 'pipe', 'ignore'] })
const closed = new Promise((done) => child.on('close', done))
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
;(async () => {
    const start = Date.now()
    let sent = 0
    for await (const chunk of child.stdout) {
        for (let at = 0; at < chunk.length; at += 16384) {
            const piece = chunk.subarray(at, Math.min(at + 16384, at + cutAfter - sent))
            await new Promise((done) => process.stdout.write(piece, done))
            sent += piece.length
            fs.appendFileSync(${JSON.stringify(received)}, piece.length + '\\n')
            if (sent >= cutAfter) { child.kill('SIGKILL'); process.exit(255) }
            const early = start + sent / bytesPerSecond * 1000 - Date.now()
            if (early > 0) await sleep(early)
        }
    }
    process.exit(await closed ?? 255)
})()
`, { mode: 0o755 })
    const start = (watched?: string): RemoteTranscripts => new RemoteTranscripts({
        sessions: () => ids.map((sessionId, n) => ({ sessionId, pid: 1000 + n, target: { host: 'fakehost' }, watched: sessionId === watched })),
        onConversation: () => undefined,
        dir: join(box.root, 'copies'), controlDir: join(box.root, 'cm'), sshBinary: ssh, tickMs: 200
    })
    const read = (file: string): string => { try { return readFileSync(file, 'utf8') } catch { return '' } }
    return {
        start, speed, transcript, conversation, ids,
        same: (remote: RemoteTranscripts, n: number): boolean => read(remote.copyPath(ids[n])) === read(transcript(n)),
        copied: (remote: RemoteTranscripts): number => ids.reduce((sum, id) => { try { return sum + statSync(remote.copyPath(id)).size } catch { return sum } }, 0),
        receivedBytes: (): number => readFileSync(received, 'utf8').split('\n').reduce((sum, n) => sum + Number(n), 0),
        remove: () => rmSync(box.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
}

for (const python of [true, false]) {
    const how = python ? 'python' : 'no python on the host'

    test(`T1010 a slow line moves on with every request, the watched session first (${how})`, async () => {
        test.setTimeout(60_000)
        const host = slowHost(24, MB, python)
        const last = host.ids.length - 1
        const remote = host.start(host.ids[last])
        try {
            // one request for everything would take 24 s: past the 20 s an ssh may be silent or, before, take in all
            host.speed({ bytesPerSecond: MB })
            remote.start()
            await expect.poll(() => host.same(remote, last), { timeout: 8_000 }).toBe(true)
            appendFileSync(host.transcript(last), line(last, 9_999, 300))
            await expect.poll(() => host.same(remote, last), { timeout: 6_000 }).toBe(true)
            const before = host.copied(remote)
            await expect.poll(() => host.copied(remote), { timeout: 6_000 }).toBeGreaterThan(before + MB)
        } finally {
            remote.stop()
            host.remove()
        }
    })

    test(`T1010 a short session is not held behind the others' long backlog (${how})`, async () => {
        test.setTimeout(60_000)
        const host = slowHost(4, 6 * MB, python)
        writeFileSync(host.transcript(3), line(3, 0, 100))
        const remote = host.start()
        try {
            host.speed({ bytesPerSecond: 2 * MB })
            remote.start()
            await expect.poll(() => host.same(remote, 3), { timeout: 20_000 }).toBe(true)
            host.speed({ bytesPerSecond: MB / 2 })
            appendFileSync(host.transcript(3), line(3, 1, 100))
            await expect.poll(() => host.same(remote, 3), { timeout: 8_000 }).toBe(true)
            expect(host.same(remote, 2)).toBe(false)
        } finally {
            remote.stop()
            host.remove()
        }
    })

    test(`T1010 what came whole before the line was cut is kept (${how})`, async () => {
        const host = slowHost(3, MB / 4, python)
        const remote = host.start()
        try {
            host.speed({ bytesPerSecond: 100 * MB, cutAfter: 600 * 1024 })
            await remote.tick()
            expect([0, 1, 2].map((n) => host.same(remote, n))).toEqual([true, true, false])
            await expect.poll(async () => { await remote.tick(); return host.same(remote, 2) }).toBe(true)
        } finally {
            host.remove()
        }
    })

    test(`T1010 after a restart the copies go on from where they were, and one that is no longer the start of its file begins again (${how})`, async () => {
        const host = slowHost(5, MB / 2, python)
        const first = host.start()
        try {
            host.speed({ bytesPerSecond: 100 * MB })
            await expect.poll(async () => { await first.tick(); return host.ids.every((_, n) => host.same(first, n)) }).toBe(true)
            const before = host.receivedBytes()
            appendFileSync(host.transcript(0), line(0, 9_999, 300))
            const whole = readFileSync(host.transcript(2), 'utf8')
            const again = host.start()
            host.ids.forEach((id, n) => again.remember(id, host.conversation(n)))
            await again.tick()
            expect(host.same(again, 0), 'new lines').toBe(true)
            expect(host.same(again, 1), 'nothing new').toBe(true)
            expect(host.receivedBytes() - before, 'only the ends came').toBeLessThan(64 * 1024)

            // written anew while this app was away: longer, as long, and shorter by less than what is compared
            writeFileSync(host.transcript(2), Array.from({ length: 80 }, (_, i) => line(2, i + 5, 8192)).join(''))
            writeFileSync(host.transcript(3), readFileSync(host.transcript(3), 'utf8').slice(0, -3000) + '#'.repeat(3000))
            writeFileSync(host.transcript(4), readFileSync(host.transcript(4), 'utf8').slice(0, -100))
            const third = host.start()
            host.ids.forEach((id, n) => third.remember(id, host.conversation(n)))
            await third.tick()
            expect(readFileSync(third.copyPath(host.ids[2]), 'utf8'), 'never two files in one copy').toBe(whole)
            await expect.poll(async () => { await third.tick(); return host.ids.every((_, n) => host.same(third, n)) }).toBe(true)
        } finally {
            host.remove()
        }
    })
}
