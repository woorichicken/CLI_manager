import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

/**
 * T1561 — a `ps` or `lsof` that never ends is given up after 10 seconds, so the conversation of a terminal is still found.
 * `ps` and `lsof` are scripts in front of the PATH: each hangs while its flag file is there.
 */
test.describe.configure({ mode: 'parallel' })

const LIMIT_MS = 10_000
const SHELL = 11
const OTHER_SHELL = 12
const [ONE, TWO] = ['aaaaaaaa-0000-4000-8000-000000001561', 'bbbbbbbb-0000-4000-8000-000000001561']
let root = ''
const PATH = process.env.PATH
let hung: () => number[]
let hang: (tool: string, on: boolean) => void

/** `answer` is shell code; `before` runs ahead of a hang. */
function tool(name: string, answer: string, before = ''): void {
    fs.writeFileSync(path.join(root, 'bin', name), `#!/bin/sh\nif [ -f '${root}/hang-${name}' ]; then\n${before}\necho $$ >> '${root}/hung'\nexec sleep 600\nfi\n${answer}\n`, { mode: 0o755 })
}

test.beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1561-')))
    fs.mkdirSync(path.join(root, 'bin'))
    process.env.PATH = `${path.join(root, 'bin')}:/usr/bin:/bin`
    hung = () => (fs.existsSync(path.join(root, 'hung')) ? fs.readFileSync(path.join(root, 'hung'), 'utf8').trim().split('\n').map(Number) : [])
    hang = (name, on) => (on ? fs.writeFileSync(path.join(root, `hang-${name}`), '') : fs.rmSync(path.join(root, `hang-${name}`)))
})

const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

test.afterEach(() => {
    process.env.PATH = PATH
    for (const pid of hung()) if (alive(pid)) process.kill(pid, 'SIGKILL')
    fs.rmSync(root, { recursive: true, force: true })
})

/** One pass that hangs, one asked for meanwhile, and whether the first ended in time without leaving its process. */
async function passThatHangs(tick: () => Promise<void>): Promise<void> {
    const began = Date.now()
    const first = tick()
    await expect.poll(() => hung().length).toBe(1)
    await tick()
    expect(hung(), 'no second one beside the one that hangs').toHaveLength(1)
    await Promise.race([first, new Promise((_, reject) => setTimeout(() => reject(new Error('the pass never ended')), LIMIT_MS + 4_000))])
    expect(Date.now() - began).toBeGreaterThan(LIMIT_MS - 1_000)
    await expect.poll(() => hung().filter(alive)).toEqual([])
}

/* eslint-disable @typescript-eslint/no-require-imports */

test('Claude: a ps that never ends', async () => {
    const { PS_ENV } = require('../../src/main/CodexSessionLocator') as typeof import('../../src/main/CodexSessionLocator')
    // a copy of the environment as it was when some spec of this worker first loaded that file
    PS_ENV.PATH = process.env.PATH
    const { ClaudeSessionSync } = require('../../src/main/ClaudeSessionSync') as typeof import('../../src/main/ClaudeSessionSync')
    tool('ps', `echo '${process.pid} ${SHELL} claude'; echo '${SHELL} 1 -zsh'`)
    fs.mkdirSync(path.join(root, 'sessions'))
    fs.writeFileSync(path.join(root, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: ONE, startedAt: 1, kind: 'interactive' }))
    const told: string[] = []
    const sync = new ClaudeSessionSync({ configDir: () => root, ptyPids: () => new Map([[SHELL, 't1']]), onConversation: (terminal, id) => told.push(`${terminal} ${id}`) })
    hang('ps', true)
    await passThatHangs(() => sync.tick())
    expect(told).toEqual([])
    hang('ps', false)
    await sync.tick()
    PS_ENV.PATH = PATH
    expect(told).toEqual([`t1 ${ONE}`])
})

function agy(told: string[]) {
    const { AgySessionSync } = require('../../src/main/AgySessionSync') as typeof import('../../src/main/AgySessionSync')
    fs.mkdirSync(path.join(root, 'presence'))
    tool('ps', `echo '21 ${SHELL} agy'; echo '22 ${OTHER_SHELL} agy'; echo '${SHELL} 1 -zsh'; echo '${OTHER_SHELL} 1 -zsh'`)
    return new AgySessionSync({ dataDir: () => root, ptyPids: () => new Map([[SHELL, 't1'], [OTHER_SHELL, 't2']]), onConversation: (terminal, id) => told.push(`${terminal} ${id}`) })
}
const lock = (id: string): string => `echo 'n${root}/presence/${id}.lock'`

test('agy: a ps that never ends', async () => {
    const told: string[] = []
    const sync = agy(told)
    tool('lsof', `case "$*" in *21*) ${lock(ONE)};; *) ${lock(TWO)};; esac`)
    hang('ps', true)
    await passThatHangs(() => sync.tick())
    expect(told).toEqual([])
    hang('ps', false)
    await sync.tick()
    expect(told).toEqual([`t1 ${ONE}`, `t2 ${TWO}`])
})

test('agy: an lsof that never ends says nothing with what it had printed, and holds no other terminal back', async () => {
    const told: string[] = []
    const sync = agy(told)
    // only the first agy's hangs, after the first of its two locks: which conversation it shows cannot be told
    tool('lsof', `case "$*" in *21*) ${lock(ONE)};; *) ${lock(TWO)};; esac`, `case "$*" in *22*) ${lock(TWO)}; exit 0;; esac\n${lock(ONE)}`)
    hang('lsof', true)
    const now = Date.now()
    await passThatHangs(() => sync.tick(now))
    expect(told).toEqual([`t2 ${TWO}`])
    hang('lsof', false)
    await sync.tick(now + 31_000)
    expect(told).toEqual([`t2 ${TWO}`, `t1 ${ONE}`])
})

/** Two stores hold a session of the same folder and title: the usual one, and the one this OpenCode has open. */
function opencode(told: string[]) {
    const { OpencodeSessionSync } = require('../../src/main/OpencodeSessionSync') as typeof import('../../src/main/OpencodeSessionSync')
    const { storeV1 } = require('./ovis-port/opencodeStoreV1') as typeof import('./ovis-port/opencodeStoreV1')
    const [usual, own] = ['ses_usual', 'ses_own'].map((id) => {
        const store = storeV1()
        store.db.prepare("INSERT INTO session (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated) VALUES (?, 'p', NULL, 's', ?, 'Time limit', '1.18.15', 1, 2)").run(id, root)
        return store.path
    })
    tool('ps', `echo '21 ${SHELL} 01:00 opencode'; echo '${SHELL} 1 02:00 -zsh'`)
    const folder = `echo fcwd; echo 'n${root}'`
    tool('lsof', `${folder}; echo f12; echo 'n${own}'`, folder)
    return new OpencodeSessionSync({
        defaultStore: () => usual, ptyPids: () => new Map([[SHELL, 't1']]), title: () => 'OC | Time limit',
        onSession: (terminal, id) => told.push(`${terminal} ${id}`)
    })
}

for (const name of ['ps', 'lsof']) {
    test(`OpenCode: ${name === 'ps' ? 'a ps that never ends' : 'an lsof that never ends says nothing with what it had printed'}`, async () => {
        const told: string[] = []
        const sync = opencode(told)
        hang(name, true)
        const now = Date.now()
        await passThatHangs(() => sync.tick(now))
        expect(told).toEqual([])
        hang(name, false)
        await sync.tick(now + 31_000)
        expect(told).toEqual(['t1 ses_own'])
    })
}
