import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AppLog, appLog, errorKind, type AppLogOptions } from '../../src/main/appLog'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { slowHost } from './fixtures/slow-host'

/**
 * T1110 — the app's own log (decision 0039): what happened, never what was said. Every way in is given a marked text
 * and the files must not hold it. Electron-less; T1111 is the app.
 */

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const MB = 1024 * 1024
const START = new Date(2026, 11, 24, 10, 0).getTime()
const SESSION = '0123abcd-1111-4222-8333-444455556666'
const SAID = 'canary-머리글-9137'
const TOKEN = ['sk', 'ant', 'a1b2c3d4e5f6g7h8i9j0k1l2'].join('-')

let dir: string
let clock: number
test.beforeEach(() => {
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 't1110-')), 'app-log')
    clock = START
})
test.afterEach(() => {
    appLog.setEnabled(false)
    fs.rmSync(path.dirname(dir), { recursive: true, force: true })
})

const options = (more: Partial<AppLogOptions> = {}): AppLogOptions => ({ dir, enabled: true, now: () => clock, freeBytes: () => Infinity, ...more })
function started(more: Partial<AppLogOptions> = {}): AppLog {
    const log = new AppLog()
    log.start(options(more))
    return log
}
const files = (): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])
const text = (): string => files().map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join('')
const lines = (): Record<string, unknown>[] => text().split('\n').filter(Boolean).map((line) => JSON.parse(line))
const mode = (file: string): number => fs.statSync(file).mode & 0o777

test('T1110 a line: time, event, short session id, numbers and plain words; 0600 in a 0700 folder', () => {
    started().event('input-refused', { session: SESSION, code: 'awaiting_input', written: false, ms: 12.6, none: undefined })
    expect(files()).toEqual(['2026-12-24.jsonl'])
    expect(lines()).toEqual([{ at: new Date(START).toISOString(), event: 'input-refused', session: '0123abcd', code: 'awaiting_input', written: false, ms: 13 }])
    expect([mode(dir), mode(path.join(dir, files()[0]))]).toEqual([0o700, 0o600])
})

test('T1110 marked text, tokens, paths and commands given to every way in are in no file', () => {
    const log = started()
    const home = `${os.homedir()}/Secret Project/${SAID}.md`
    const said = [SAID, `please fix ${SAID}`, TOKEN, home, `claude --resume ${SAID}`, `[note] ${SAID}`, `${SAID}\n${TOKEN}`]
    const stackLike = new Error(`failed\n    at ${SAID.replace(/[^a-z]/g, '')} (/x/hunter2.js:1:2)`)
    const odd = Object.assign(new Error(SAID), { name: SAID, code: `${SAID} ${TOKEN}`, stderr: SAID })
    class Told extends Error {}
    Object.defineProperty(Told, 'name', { value: `said ${SAID}` })
    for (const words of said) {
        log.event('some-event', { session: words, code: words, why: words, line: words, from: words })
        for (const level of ['warn', 'error'] as const) {
            log.console(level, [words, words, { words }])
            log.console(level, [`[tagged] ${words}:`, new Error(words)])
            log.console(level, [`[tagged] ${words}:`, stackLike, odd, new Told(words)])
            log.console(level, ['[tagged] failed:', odd], `Error: ${words}\n    at ${words} (/x/y.js:1:2)`)
            log.console(level, ['[tagged] failed:', new Told(words)])
        }
    }
    clock += 2 * MINUTE
    log.flush()
    expect(lines().length).toBeGreaterThan(5)
    for (const part of [...said, SAID, 'canary', '9137', '머리글', 'hunter2', 'Secret', os.homedir(), TOKEN.slice(0, 12)]) expect(text(), part).not.toContain(part)
})

test('T1110 a console line keeps its tag, the error\'s kind and code, and the places in the code', () => {
    const missing = (() => { try { fs.readFileSync('/none/such'); return null } catch (error) { return error } })()
    started().console('error', ['[Home Workspace] could not read:', missing], 'Error\n    at Store.save (/Applications/X.app/out/main/index.js:120:7)\n    at next (/x/other.js:1:1)')
    expect(lines()[0]).toMatchObject({ event: 'error', tag: 'Home-Workspace', line: 'Store.save@index.js:120', error: 'Error', code: 'ENOENT' })
    started().console('warn', ['no tag', new ControlApiError(409, 'agent_starting', SAID)])
    expect(lines()[1]).toMatchObject({ event: 'warn', error: 'ControlApiError', code: 'agent_starting', from: expect.stringMatching(/t1110-app-log-unit\.spec\.ts:\d+$/) })
})

test('T1110 an error that cannot be read does not throw into the code that prints it; a name that is not a word is not written', () => {
    const log = started()
    const revoked = Proxy.revocable(new Error(SAID), {})
    revoked.revoke()
    const throwing = Object.defineProperty(new Error(SAID), 'code', { get() { throw new Error(SAID) } })
    const symbol = Object.assign(new Error('x'), { message: Symbol(SAID) as unknown as string })
    for (const odd of [revoked.proxy, throwing, symbol]) {
        log.console('error', ['[tagged]', odd])
        expect(() => errorKind(odd)).not.toThrow()
    }
    log.event(`said ${SAID}`, { ok: true })
    log.event('fine', { [`${os.homedir()}/${SAID}`]: 1, ok: true })
    expect(lines().at(-1)).toEqual({ at: expect.any(String), event: 'fine', ok: true, ...(lines().at(-1)?.left ? { left: expect.any(Number) } : {}) })
    for (const part of [SAID, 'canary', os.homedir()]) expect(text()).not.toContain(part)
})

test('T1110 the same line again is counted: told after a minute, then ten, then hourly', () => {
    const log = started()
    for (let second = 0; second < 3 * 60 * 60; second++) {
        log.event('remote-chat-cut', { session: SESSION, ms: second })
        clock += 1000
    }
    log.event('input-refused', { session: SESSION, code: 'exited' })
    log.flush()
    const cuts = lines().filter((line) => line.event === 'remote-chat-cut')
    expect(cuts.length).toBeLessThan(8)
    expect(cuts.reduce((sum, line) => sum + (line.again === undefined ? 1 : Number(line.again)), 0)).toBe(3 * 60 * 60)
    expect(lines().filter((line) => line.event === 'input-refused')).toHaveLength(1)
})

test('T1110 a full file is followed by the next; the folder keeps its size and 14 days, and no other file is touched', () => {
    fs.mkdirSync(dir, { recursive: true })
    const put = (name: string, bytes: number): void => fs.writeFileSync(path.join(dir, name), 'x'.repeat(bytes))
    put('2026-12-09.jsonl', 10)
    put('2026-12-10.jsonl', 10)
    put('notes.txt', 10)
    const log = started()
    expect(files()).toEqual(['2026-12-10.jsonl', 'notes.txt'])
    put('2026-12-24.jsonl', 2 * MB - 20)
    log.event('one')
    expect(files()).toContain('2026-12-24.2.jsonl')
    for (let day = 11; day <= 20; day++) put(`2026-12-${day}.jsonl`, 2 * MB)
    clock += DAY
    log.event('two')
    const total = files().filter((name) => name.endsWith('.jsonl')).reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0)
    expect(total).toBeLessThanOrEqual(20 * MB)
    expect(files()).toEqual(expect.arrayContaining(['2026-12-20.jsonl', '2026-12-24.2.jsonl', '2026-12-25.jsonl', 'notes.txt']))
    expect(files()).not.toContain('2026-12-11.jsonl')
    // a run that starts later the same day goes on in the last file
    put('2026-12-25.3.jsonl', 5)
    started().event('three')
    expect(fs.readFileSync(path.join(dir, '2026-12-25.3.jsonl'), 'utf8')).toContain('three')
})

test('T1110 a nearly full disk or a failed write stops the log, not the app; it goes on a minute later and says how many are missing', () => {
    let free = 100 * MB
    let broken = false
    const log = started({ freeBytes: () => free, append: (file, line) => { if (broken) throw Object.assign(new Error(SAID), { code: 'ENOSPC' }); fs.appendFileSync(file, line) } })
    log.event('one')
    log.event('two')
    expect(lines()).toEqual([])
    free = Infinity
    clock += MINUTE
    log.event('three')
    expect(lines()).toMatchObject([{ event: 'three', left: 2 }])
    broken = true
    log.event('four')
    broken = false
    log.event('five')
    clock += MINUTE
    log.event('six')
    expect(lines().slice(1)).toMatchObject([{ event: 'six', left: 2 }])
    const file = path.join(path.dirname(dir), 'a-file')
    fs.writeFileSync(file, '')
    const nowhere = new AppLog()
    nowhere.start(options({ dir: path.join(file, 'app-log') }))
    nowhere.event('seven')
})

test('T1110 off: nothing is written, old files still expire; the switch works while the app runs', () => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '2026-11-01.jsonl'), 'x')
    const log = started({ enabled: false })
    log.event('one')
    expect(files()).toEqual([])
    log.setEnabled(true)
    log.event('two')
    log.setEnabled(false)
    log.event('three')
    expect(lines().map((line) => line.event)).toEqual(['log-on', 'two', 'log-off'])
    const never = new AppLog()
    never.event('before start')
    expect(never.on).toBe(false)
})

test('T1110 remote Chat: one line when the host\'s line fails time after time, one when it answers', async () => {
    const host = slowHost(3, MB, true)
    const remote = host.start()
    appLog.start(options({ now: Date.now, dir }))
    try {
        host.speed({ bytesPerSecond: 100 * MB, cutAfter: 100 * 1024 })
        for (let i = 0; i < 2; i++) await remote.tick()
        expect(lines()).toEqual([])
        for (let i = 0; i < 4; i++) await remote.tick()
        expect(lines()).toMatchObject([{ event: 'remote-chat-cut', tries: 3, kept: 0, bytes: 100 * 1024 }])
        expect(String(lines()[0].why)).toMatch(/^ssh-exit-/)
        host.speed({ bytesPerSecond: 100 * MB })
        for (let i = 0; i < 2; i++) await remote.tick()
        expect(lines().slice(1)).toMatchObject([{ event: 'remote-chat-answers', tries: 6 }])
        expect(text()).not.toContain('fakehost')
    } finally {
        remote.stop()
        await host.remove()
    }
})

/** A service over one terminal of an agent session, as T912 has it. */
function service(front: 'agent' | 'shell', more: { exited?: boolean; stuck?: boolean } = {}): ControlApiService {
    const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: SESSION, initialCommand: 'claude', cliToolName: 'claude' }] }] }
    const writes: string[] = []
    return new ControlApiService({
        store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
        broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} },
        terminals: {
            awaitsNewShell: () => false,
            events: new EventEmitter(), hasTerminal: () => true, attachedPty: () => 'pty', hasChildProcess: async () => true, foregroundProgram: async () => '42',
            foregroundBotProcess: async () => (front === 'shell' ? { shellSince: 0 } : '42:10'),
            writeInput(_id: string, value: string) { writes.push(value) }
        },
        mirror: new Proxy({
            attach() {}, flush: async () => {}, lastOutputAt: () => 0, screen: () => [], screenStatus: () => ({ busy: false, question: null }), hasExited: () => !!more.exited,
            inputBox: () => ({ typed: writes.at(-1) === '\r' && !more.stuck ? '' : writes.filter((write) => write !== '\r').join('') })
        } as Record<string, unknown>, { get: (known, name: string) => known[name] ?? (() => false) })
    } as unknown as ControlApiDeps)
}

test('T1110 input: a line for refused, left unsent and taken by a shell, with the app\'s own code; none for input that went in', async () => {
    test.setTimeout(60_000)
    appLog.start(options({ now: Date.now, dir }))
    const send = { text: `${SAID} ${TOKEN}` }
    await service('agent').sendInput(SESSION, send)
    await new Promise((done) => setTimeout(done, 50))
    expect(lines()).toEqual([])
    await expect(service('agent', { exited: true }).sendInput(SESSION, send)).rejects.toMatchObject({ code: 'exited' })
    await expect(service('shell').sendInput(SESSION, { ...send, requireForeground: 'not-shell' })).rejects.toMatchObject({ code: 'no_foreground' })
    await service('shell').sendInput(SESSION, send)
    await expect.poll(() => lines().length).toBe(3)
    await service('agent', { stuck: true }).sendInput(SESSION, send)
    await expect.poll(() => lines().length).toBe(4)
    expect(lines()).toMatchObject([
        { event: 'input-refused', session: '0123abcd', code: 'exited', written: false },
        { event: 'input-refused', session: '0123abcd', code: 'no_foreground', written: false },
        { event: 'input-into-shell', session: '0123abcd' },
        { event: 'input-not-submitted', session: '0123abcd' }
    ])
    for (const part of [SAID, 'canary', TOKEN]) expect(text()).not.toContain(part)
})
