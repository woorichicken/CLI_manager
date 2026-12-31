import { test, expect } from '@playwright/test'
import { execFileSync, spawn } from 'child_process'
import { EventEmitter } from 'events'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { BotService, type BotServiceDeps } from '../../src/main/BotService'
import { createBotHome } from '../../src/main/botHomes'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService } from '../../src/main/ControlApiService'
import { DEFAULT_CONTROL_API } from '../../src/shared/types'

/**
 * T2080 — the freeze itself: pictures are named that do not open for three seconds, as behind a permission window, also
 * with the app's own file threads held before that. Written against the API alone, so it also runs on the code from before the fix, where it fails.
 */

const HELD = path.join(__dirname, 'fixtures/held-open.cjs')
const HELD_MS = 3000
const FACES = 6
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

interface Served {
    root: string
    home: string
    call: (route: string, body?: unknown) => Promise<number>
}

/** The API over a bot of its own, with the pipes opened from the other side after `HELD_MS`. */
async function served(pipes: string[], work: (served: Served) => Promise<void>): Promise<void> {
    require(HELD)
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2080-api-')))
    const before = process.env.NODE_OPTIONS
    process.env.NODE_OPTIONS = `--require ${JSON.stringify(HELD)}`
    const held = pipes.map((name) => path.join(root, name))
    execFileSync('mkfifo', held)
    createBotHome(root, { name: 'event' })
    const kept = new Map<string, unknown>()
    const store = { get: (key: string) => kept.get(key), set: (key: string, value: unknown) => void kept.set(key, value) }
    const bots = new BotService({ root: () => root, sessions: () => [], itemCounts: () => ({ open: 0, needsYou: 0 }) } as unknown as BotServiceDeps)
    const service = new ControlApiService({ store, bots: () => bots, broadcast: () => undefined, terminals: { events: new EventEmitter() } } as never)
    const server = new ControlApiServer({ service, store, appVersion: 't2080', homeDir: path.join(root, 'api') } as never)
    expect(await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })).toMatchObject({ running: true })
    const release = spawn('/bin/sh', ['-c', `sleep ${HELD_MS / 1000}; for pipe in "$@"; do sleep 0.5 <> "$pipe" & done; wait`, 'sh', ...held], { stdio: 'ignore' })
    try {
        const { url, token } = JSON.parse(fs.readFileSync(path.join(root, 'api/control-api.json'), 'utf-8')) as { url: string; token: string }
        const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
        const call = async (route: string, body?: unknown): Promise<number> =>
            (await fetch(url + route, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) })).status
        await work({ root, home: path.join(root, 'event'), call })
    } finally {
        release.kill('SIGKILL')
        if (before === undefined) delete process.env.NODE_OPTIONS
        else process.env.NODE_OPTIONS = before
        await server.apply({ ...DEFAULT_CONTROL_API, enabled: false, port: 0 })
        fs.rmSync(root, { recursive: true, force: true })
    }
}

/** Asks again and again until shortly before the pipes are let go: the longest round, its pause included — a stop may fall there. */
async function longestWait(ask: () => Promise<unknown>): Promise<number> {
    const from = performance.now()
    let longest = 0
    let rounds = 0
    while (performance.now() - from < HELD_MS - 1000) {
        const asked = performance.now()
        await ask()
        await new Promise((resolve) => setTimeout(resolve, 20))
        longest = Math.max(longest, performance.now() - asked)
        rounds++
    }
    console.log(`[t2080] longest wait ${Math.round(longest)} ms over ${rounds} rounds`)
    return longest
}

test('T2080 six requests held on their files: the API and the app\'s own reads go on', async () => {
    const faces = Array.from({ length: FACES }, (_, at) => `face-${at}.held`)
    await served(faces, async ({ root, call }) => {
        const asking = faces.map((face) => call('/v1/bots/event/profile', { picturePath: path.join(root, face) }))
        const longest = await longestWait(async () => {
            expect(await call('/v1/health')).toBe(200)
            await Promise.all(Array.from({ length: 4 }, () => fs.promises.readFile(__filename)))
        })
        expect(await Promise.all(asking)).toEqual(faces.map(() => 400))
        expect(longest).toBeLessThan(1000)
    })
})

test('T2080 the app\'s four file threads are held before anything is asked: a good picture is still saved, a held one holds nothing up', async () => {
    const threads = [0, 1, 2, 3].map((at) => `thread-${at}.held`)
    await served([...threads, 'face.held'], async ({ root, home, call }) => {
        const opened = threads.map((name) => new Promise<void>((resolve) => fs.open(path.join(root, name), 'r', (_error, fd) => fs.close(fd, () => resolve()))))
        let threadsFree = false
        const read = fs.promises.readFile(__filename).then(() => (threadsFree = true))
        const good = path.join(root, 'good.png')
        fs.writeFileSync(good, PNG)
        const from = performance.now()
        expect(await call('/v1/bots/event/profile', { picturePath: good })).toBe(200)
        expect(performance.now() - from, 'the good picture').toBeLessThan(1000)
        expect(fs.readFileSync(path.join(home, 'avatar.png')).equals(PNG)).toBe(true)

        const asking = call('/v1/bots/event/profile', { picturePath: path.join(root, 'face.held') })
        const longest = await longestWait(async () => expect(await call('/v1/health')).toBe(200))
        const stillHeld = !threadsFree
        expect(await asking).toBe(400)
        await Promise.all([read, ...opened])
        expect(longest).toBeLessThan(1000)
        expect(stillHeld, 'the four were held all along').toBe(true)
    })
})
