import { test, expect } from '@playwright/test'
import { spawn, execFileSync, type ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { AgySessionSync, type AgyProcess } from '../../src/main/AgySessionSync'
import { ClaudeSessionSync, type StoredLink } from '../../src/main/ClaudeSessionSync'
import { OpencodeSessionSync, type OpencodeProcess } from '../../src/main/OpencodeSessionSync'
import { storeV1 } from './ovis-port/opencodeStoreV1'

/**
 * T211 — a sync tells again a conversation it reported before once the saved link has moved on (rel-1390).
 *
 * Each sync kept the last id it reported per terminal and never reported it again. In one terminal:
 * OpenCode A → Claude B (the saved link becomes B) → Claude exits (the link is cleared) → `opencode --session A`.
 * A was found again, but the sync remembered A and stayed quiet, so the Chat was not linked to A and the next
 * start did not resume it. Claude (B → exit → resume B) and agy had the same cache.
 *
 * The same id is told again when the saved link no longer names it and either the link is empty (cleared on
 * exit) or another process holds it now. The same process under a link another tool took is not: two tools
 * alive in one terminal (one suspended with job control) would otherwise take the link from each other on
 * every pass.
 *
 * `saved` below stands in for config.json: the callback does what index.ts does — skip when the saved link
 * already names it, otherwise save it (persistDetectedSession). A cleared or switched link is written to it
 * directly, the way `clear-session-cli-info` and another tool's sync do.
 */

const TERMINAL = 'term-1'

function savedLinks(guard: (link: StoredLink, id: string) => boolean, tool: string, shared?: Map<string, StoredLink>) {
    const saved = shared ?? new Map<string, StoredLink>([[TERMINAL, {}]])
    const calls: string[] = []
    let persists = 0
    let reads = 0
    return {
        saved,
        calls,
        persists: () => persists,
        reads: () => reads,
        storedLinks: () => (reads++, saved),
        report: (terminalId: string, id: string) => {
            calls.push(id)
            const link = saved.get(terminalId)
            if (!link || guard(link, id)) return
            saved.set(terminalId, { cliToolName: tool, cliSessionId: id })
            persists++
        }
    }
}

test.describe('T211 OpenCode', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 't211-opencode-'))
    test.beforeAll(() => { fs.mkdirSync(root, { recursive: true }) })
    test.afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
    const SESSION = 'ses_t211a'

    function harness(options: { links?: boolean; saved?: Map<string, StoredLink> } = {}) {
        const store = storeV1(SESSION, fs.mkdtempSync(path.join(root, 'store-')))
        const s = savedLinks((link, id) => link.cliToolName === 'opencode' && link.cliSessionId === id, 'opencode', options.saved)
        const shell: OpencodeProcess = { pid: 200, ppid: 1, age: 9999, args: '-zsh' }
        let opencode: OpencodeProcess = { pid: 300, ppid: 200, age: 60, args: `opencode --session ${SESSION}` }
        let rows: OpencodeProcess[] = [shell, opencode]
        const sync = new OpencodeSessionSync({
            defaultStore: () => store.path,
            ptyPids: () => new Map([[200, TERMINAL]]),
            // no session title on screen: the command line names the session
            title: () => null,
            onSession: (terminalId, id) => s.report(terminalId, id),
            // every tick scans, so a quiet result is not just a skipped scan
            fullScanMs: 0,
            processes: async () => rows,
            openFiles: async () => ({ cwd: root, files: [store.path] }),
            ...(options.links === false ? {} : { storedLinks: s.storedLinks })
        })
        return {
            sync,
            ...s,
            running: (on: boolean) => { rows = on ? [shell, opencode] : [shell, { pid: 301, ppid: 200, age: 5, args: 'claude' }] },
            /** `opencode --session A` started again: a new process */
            restart: () => { opencode = { ...opencode, pid: opencode.pid + 10, age: 1 }; rows = [shell, opencode] }
        }
    }

    test('A → Claude B → cleared → `opencode --session A`: A is reported again and saved', async () => {
        const h = harness()
        await h.sync.tick(1_000)
        expect(h.calls).toEqual([SESSION])
        for (let t = 2; t <= 4; t++) await h.sync.tick(t * 1_000)
        expect(h.calls).toHaveLength(1)
        // Claude B runs in the terminal, then exits and the link is cleared
        h.running(false)
        h.saved.set(TERMINAL, { cliToolName: 'claude', cliSessionId: '21121121-0000-4000-8000-00000000000b' })
        await h.sync.tick(5_000)
        h.saved.set(TERMINAL, {})
        h.restart()
        await h.sync.tick(6_000)
        expect(h.calls).toEqual([SESSION, SESSION])
        expect(h.saved.get(TERMINAL)).toEqual({ cliToolName: 'opencode', cliSessionId: SESSION })
        // steady again: no more calls, no more saves
        for (let t = 7; t <= 10; t++) await h.sync.tick(t * 1_000)
        expect(h.calls).toHaveLength(2)
        expect(h.persists()).toBe(2)
    })

    test('the link taken by another tool, A started again with no scan in between: A is reported again', async () => {
        const h = harness()
        await h.sync.tick(1_000)
        h.saved.set(TERMINAL, { cliToolName: 'claude', cliSessionId: '21121121-0000-4000-8000-00000000000b' })
        h.restart()
        await h.sync.tick(2_000)
        expect(h.calls).toEqual([SESSION, SESSION])
        expect(h.saved.get(TERMINAL)?.cliToolName).toBe('opencode')
    })

    test('the link taken by another tool while the same OpenCode runs on (suspended beside it): not taken back', async () => {
        const h = harness()
        await h.sync.tick(1_000)
        h.saved.set(TERMINAL, { cliToolName: 'claude', cliSessionId: '21121121-0000-4000-8000-00000000000b' })
        for (let t = 2; t <= 5; t++) await h.sync.tick(t * 1_000)
        expect(h.calls).toEqual([SESSION])
        expect(h.saved.get(TERMINAL)?.cliToolName).toBe('claude')
    })

    test('A restarted under its own link, then suspended while Claude B takes the link: B stays (Codex re-review)', async () => {
        const h = harness()
        await h.sync.tick(1_000)
        // OpenCode exits without clearing the link; `opencode --session A` again — a new process under link A
        h.restart()
        await h.sync.tick(2_000)
        expect(h.calls).toEqual([SESSION])
        // that OpenCode is suspended (Ctrl+Z) and Claude B takes the link
        const b = { cliToolName: 'claude', cliSessionId: '21121121-0000-4000-8000-00000000000b' }
        h.saved.set(TERMINAL, b)
        for (let t = 3; t <= 6; t++) await h.sync.tick(t * 1_000)
        expect(h.calls).toEqual([SESSION])
        expect(h.saved.get(TERMINAL)).toEqual(b)
    })

    test('a terminal the saved links do not list, or no saved links at all: reported once, as before', async () => {
        const unknown = harness()
        unknown.saved.clear()
        for (let t = 1; t <= 4; t++) await unknown.sync.tick(t * 1_000)
        expect(unknown.calls).toEqual([SESSION])
        const none = harness({ links: false })
        for (let t = 1; t <= 4; t++) await none.sync.tick(t * 1_000)
        expect(none.calls).toEqual([SESSION])
    })

    test('the saved links are read once a scan, and only when a repeat would be skipped', async () => {
        const h = harness()
        await h.sync.tick(1_000)
        expect(h.reads()).toBe(0)
        for (let t = 2; t <= 4; t++) await h.sync.tick(t * 1_000)
        expect(h.reads()).toBe(3)
    })
})

test.describe('T211 agy', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't211-agy-'))
    test.beforeAll(() => { fs.mkdirSync(path.join(home, 'presence'), { recursive: true }) })
    test.afterAll(() => fs.rmSync(home, { recursive: true, force: true }))
    const CONVERSATION = '21121121-0000-4000-8000-00000000000a'

    function harness(saved?: Map<string, StoredLink>) {
        const s = savedLinks((link, id) => link.cliToolName === 'agy' && link.cliSessionId === id, 'agy', saved)
        const rows: AgyProcess[] = [{ pid: 200, ppid: 1, args: '-zsh' }, { pid: 201, ppid: 200, args: 'agy' }]
        let running = true
        const sync = new AgySessionSync({
            dataDir: () => home,
            ptyPids: () => new Map([[200, TERMINAL]]),
            onConversation: (terminalId, id) => s.report(terminalId, id),
            fullScanMs: 0,
            processes: async () => (running ? rows : rows.slice(0, 1)),
            openFiles: async () => [path.join(home, 'presence', `${CONVERSATION}.lock`)],
            storedLinks: s.storedLinks
        })
        return {
            sync,
            ...s,
            running: (on: boolean) => { running = on },
            /** `agy --conversation A` started again: a new process */
            restart: () => { rows[1] = { ...rows[1], pid: rows[1].pid + 10 }; running = true }
        }
    }

    test('A → another tool → cleared → `agy --conversation A`: A is reported again and saved', async () => {
        const h = harness()
        await h.sync.tick(1_000)
        for (let t = 2; t <= 4; t++) await h.sync.tick(t * 1_000)
        expect(h.calls).toEqual([CONVERSATION])
        h.running(false)
        h.saved.set(TERMINAL, { cliToolName: 'claude', cliSessionId: '21121121-0000-4000-8000-00000000000b' })
        await h.sync.tick(5_000)
        h.saved.set(TERMINAL, {})
        h.restart()
        await h.sync.tick(6_000)
        expect(h.calls).toEqual([CONVERSATION, CONVERSATION])
        expect(h.saved.get(TERMINAL)).toEqual({ cliToolName: 'agy', cliSessionId: CONVERSATION })
        for (let t = 7; t <= 10; t++) await h.sync.tick(t * 1_000)
        expect(h.calls).toHaveLength(2)
        expect(h.persists()).toBe(2)
    })

    test('the link taken by another tool, A started again with no scan in between: A is reported again', async () => {
        const h = harness()
        await h.sync.tick(1_000)
        h.saved.set(TERMINAL, { cliToolName: 'opencode', cliSessionId: 'ses_other' })
        h.restart()
        await h.sync.tick(2_000)
        expect(h.calls).toEqual([CONVERSATION, CONVERSATION])
        expect(h.saved.get(TERMINAL)?.cliToolName).toBe('agy')
    })

    test('A restarted under its own link, then suspended while another tool takes the link: that link stays', async () => {
        const h = harness()
        await h.sync.tick(1_000)
        h.restart()
        await h.sync.tick(2_000)
        expect(h.calls).toEqual([CONVERSATION])
        const other = { cliToolName: 'opencode', cliSessionId: 'ses_other' }
        h.saved.set(TERMINAL, other)
        for (let t = 3; t <= 6; t++) await h.sync.tick(t * 1_000)
        expect(h.calls).toEqual([CONVERSATION])
        expect(h.saved.get(TERMINAL)).toEqual(other)
    })

    test('the link taken by another tool while the same agy runs on: not taken back', async () => {
        const h = harness()
        await h.sync.tick(1_000)
        h.saved.set(TERMINAL, { cliToolName: 'opencode', cliSessionId: 'ses_other' })
        for (let t = 2; t <= 5; t++) await h.sync.tick(t * 1_000)
        expect(h.calls).toEqual([CONVERSATION])
    })
})

test.describe('T211 two tools alive in one terminal', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't211-both-'))
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 't211-both-oc-'))
    test.beforeAll(() => {
        fs.mkdirSync(path.join(home, 'presence'), { recursive: true })
        fs.mkdirSync(root, { recursive: true })
    })
    test.afterAll(() => {
        fs.rmSync(home, { recursive: true, force: true })
        fs.rmSync(root, { recursive: true, force: true })
    })

    test('agy and OpenCode both under the shell, every pass: the saved link stops changing', async () => {
        const saved = new Map<string, StoredLink>([[TERMINAL, {}]])
        const store = storeV1('ses_t211both', root)
        const shell = { pid: 200, ppid: 1, age: 9999, args: '-zsh' }
        const oc = savedLinks((link, id) => link.cliToolName === 'opencode' && link.cliSessionId === id, 'opencode', saved)
        const ag = savedLinks((link, id) => link.cliToolName === 'agy' && link.cliSessionId === id, 'agy', saved)
        const opencode = new OpencodeSessionSync({
            defaultStore: () => store.path,
            ptyPids: () => new Map([[200, TERMINAL]]),
            title: () => null,
            onSession: (terminalId, id) => oc.report(terminalId, id),
            fullScanMs: 0,
            processes: async () => [shell, { pid: 300, ppid: 200, age: 60, args: 'opencode --session ses_t211both' }],
            openFiles: async () => ({ cwd: root, files: [store.path] }),
            storedLinks: oc.storedLinks
        })
        const agy = new AgySessionSync({
            dataDir: () => home,
            ptyPids: () => new Map([[200, TERMINAL]]),
            onConversation: (terminalId, id) => ag.report(terminalId, id),
            fullScanMs: 0,
            processes: async () => [shell, { pid: 301, ppid: 200, args: 'agy' }],
            openFiles: async () => [path.join(home, 'presence', '21121121-0000-4000-8000-0000000000d1.lock')],
            storedLinks: ag.storedLinks
        })
        for (let t = 1; t <= 6; t++) {
            await opencode.tick(t * 1_000)
            await agy.tick(t * 1_000)
        }
        expect(oc.persists() + ag.persists()).toBe(2)
        expect(oc.calls).toHaveLength(1)
        expect(ag.calls).toHaveLength(1)
    })
})

test.describe('T211 Claude', () => {
    // ClaudeSessionSync reads the real process table: a real shell with a `sleep` child stands in for Claude (as in T30).
    const config = fs.mkdtempSync(path.join(os.tmpdir(), 't211-claude-'))
    const shells: ChildProcess[] = []
    const children: number[] = []
    test.beforeAll(() => { fs.mkdirSync(config, { recursive: true }) })
    test.afterAll(() => {
        for (const child of children) {
            try {
                process.kill(child, 'SIGKILL')
            } catch {
                // already gone
            }
        }
        for (const shell of shells) shell.kill('SIGKILL')
        fs.rmSync(config, { recursive: true, force: true })
    })
    const CONVERSATION = '21121121-0000-4000-8000-0000000000c1'

    async function shellWithChild(): Promise<{ shell: number; child: number }> {
        // a command after `sleep` keeps sh from exec-ing it, so `sleep` is the shell's child
        const shell = spawn('/bin/sh', ['-c', 'sleep 60; :'], { stdio: 'ignore' })
        shells.push(shell)
        for (let i = 0; i < 50; i++) {
            try {
                const child = Number(execFileSync('pgrep', ['-P', String(shell.pid)], { encoding: 'utf8' }).trim().split('\n')[0])
                if (child) {
                    children.push(child)
                    return { shell: shell.pid!, child }
                }
            } catch {
                // not forked yet
            }
            await new Promise((resolve) => setTimeout(resolve, 50))
        }
        throw new Error('the stand-in did not start')
    }

    test('B → exit (link cleared) → resume B: B is reported again and saved; steady after', async () => {
        const first = await shellWithChild()
        let terminalShell = first.shell
        const dir = path.join(config, 'sessions')
        fs.mkdirSync(dir, { recursive: true })
        const register = (pid: number) => fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, sessionId: CONVERSATION, startedAt: Date.now(), kind: 'interactive' }))
        register(first.child)
        const s = savedLinks((link, id) => link.cliSessionId === id, 'claude')
        const sync = new ClaudeSessionSync({
            configDir: () => config,
            ptyPids: () => new Map([[terminalShell, TERMINAL]]),
            onConversation: (terminalId, id) => s.report(terminalId, id),
            storedLinks: s.storedLinks
        })
        await sync.tick()
        for (let i = 0; i < 3; i++) await sync.tick()
        expect(s.calls).toEqual([CONVERSATION])
        // Claude exits and the renderer clears the link (`clear-session-cli-info`); `claude --resume B` comes back
        s.saved.set(TERMINAL, {})
        await sync.tick()
        expect(s.calls).toEqual([CONVERSATION, CONVERSATION])
        expect(s.saved.get(TERMINAL)).toEqual({ cliToolName: 'claude', cliSessionId: CONVERSATION })
        // another tool took the link while this Claude runs on (suspended beside it): not taken back
        s.saved.set(TERMINAL, { cliToolName: 'opencode', cliSessionId: 'ses_other' })
        for (let i = 0; i < 3; i++) await sync.tick()
        expect(s.calls).toHaveLength(2)
        // that Claude exits; a new Claude process on the same conversation (`claude --resume B`): told again and saved
        process.kill(first.child, 'SIGKILL')
        fs.rmSync(path.join(dir, `${first.child}.json`))
        await sync.tick()
        const second = await shellWithChild()
        terminalShell = second.shell
        register(second.child)
        await sync.tick()
        expect(s.calls).toHaveLength(3)
        expect(s.saved.get(TERMINAL)).toEqual({ cliToolName: 'claude', cliSessionId: CONVERSATION })
        for (let i = 0; i < 3; i++) await sync.tick()
        expect(s.calls).toHaveLength(3)
        expect(s.persists()).toBe(3)
        process.kill(second.child, 'SIGKILL')
        fs.rmSync(path.join(dir, `${second.child}.json`))
    })

    test('B restarted under its own link, then suspended while another tool takes the link: that link stays', async () => {
        const OTHER = '21121121-0000-4000-8000-0000000000c2'
        const dir = path.join(config, 'sessions')
        fs.mkdirSync(dir, { recursive: true })
        const register = (pid: number) => fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, sessionId: OTHER, startedAt: Date.now(), kind: 'interactive' }))
        const first = await shellWithChild()
        let terminalShell = first.shell
        register(first.child)
        const s = savedLinks((link, id) => link.cliSessionId === id, 'claude')
        const sync = new ClaudeSessionSync({
            configDir: () => config,
            ptyPids: () => new Map([[terminalShell, TERMINAL]]),
            onConversation: (terminalId, id) => s.report(terminalId, id),
            storedLinks: s.storedLinks
        })
        await sync.tick()
        expect(s.calls).toEqual([OTHER])
        // Claude exits without the link being cleared; `claude --resume B` — a new process under link B
        process.kill(first.child, 'SIGKILL')
        fs.rmSync(path.join(dir, `${first.child}.json`))
        await sync.tick()
        const second = await shellWithChild()
        terminalShell = second.shell
        register(second.child)
        await sync.tick()
        expect(s.calls).toEqual([OTHER])
        // that Claude is suspended and OpenCode A takes the link
        const taken = { cliToolName: 'opencode', cliSessionId: 'ses_other' }
        s.saved.set(TERMINAL, taken)
        for (let i = 0; i < 3; i++) await sync.tick()
        expect(s.calls).toEqual([OTHER])
        expect(s.saved.get(TERMINAL)).toEqual(taken)
    })
})
