import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { AgySessionSync, EXEC_GRACE_MS as AGY_EXEC_GRACE_MS, EXEC_TIMEOUT_MS as AGY_EXEC_TIMEOUT_MS, type ExecFileFn } from '../../src/main/AgySessionSync'
import { ClaudeSessionSync, EXEC_GRACE_MS as CLAUDE_EXEC_GRACE_MS, EXEC_TIMEOUT_MS as CLAUDE_EXEC_TIMEOUT_MS, type ClaudeExecFileFn } from '../../src/main/ClaudeSessionSync'

/**
 * T433 — AgySessionSync & ClaudeSessionSync execFile timeouts and latch recovery.
 *
 * When `lsof` (agy) or `ps` (Claude) hangs on a stalled filesystem, `execFile`
 * must time out rather than holding `running = true` forever, and the next tick
 * must run again and report the conversation once the command responds.
 */

const UUID = '11111111-2222-3333-4444-555555555555'

function withStubBin(binDir: string, fn: () => Promise<void>): Promise<void> {
    const prevPath = process.env.PATH ?? ''
    process.env.PATH = `${binDir}:${prevPath}`
    return fn().finally(() => {
        process.env.PATH = prevPath
    })
}

async function raceDeadline<T>(promise: Promise<T>, ms: number): Promise<'done' | 'hung'> {
    let timer: NodeJS.Timeout | undefined
    try {
        return await Promise.race([
            promise.then(() => 'done' as const),
            new Promise<'hung'>((resolve) => {
                timer = setTimeout(() => resolve('hung'), ms)
            })
        ])
    } finally {
        if (timer) clearTimeout(timer)
    }
}

test.describe('T433 sync execFile timeout and latch release', () => {
    test('default exec timeout and grace constants are set in both sync modules', () => {
        expect(AGY_EXEC_TIMEOUT_MS).toBe(10_000)
        expect(CLAUDE_EXEC_TIMEOUT_MS).toBe(10_000)
        expect(AGY_EXEC_GRACE_MS).toBe(1_000)
        expect(CLAUDE_EXEC_GRACE_MS).toBe(1_000)
    })

    test('AgySessionSync recovers after a hung lsof stub and reports on the next tick', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t433-agy-'))
        const dataDir = path.join(root, 'agy-data')
        const presence = path.join(dataDir, 'presence')
        const binDir = path.join(root, 'bin')
        const unblockFile = path.join(root, 'unblock')
        fs.mkdirSync(presence, { recursive: true })
        fs.mkdirSync(binDir, { recursive: true })

        const lockPath = path.join(fs.realpathSync(presence), `${UUID}.lock`)
        fs.writeFileSync(lockPath, '')

        const lsofStub = path.join(binDir, 'lsof')
        fs.writeFileSync(
            lsofStub,
            `#!/bin/sh
if [ ! -f "${unblockFile}" ]; then
  exec /bin/sleep 6
fi
printf 'p200\\nn%s\\n' "${lockPath}"
`,
            { mode: 0o755 }
        )

        const reported: Array<{ terminalId: string; id: string; command: string }> = []
        const sync = new AgySessionSync({
            dataDir: () => dataDir,
            ptyPids: () => new Map([[100, 'term-agy']]),
            processes: async () => [{ pid: 200, ppid: 100, args: 'agy --model flash' }],
            execTimeoutMs: 800,
            onConversation: (terminalId, id, command) => reported.push({ terminalId, id, command })
        })

        try {
            await withStubBin(binDir, async () => {
                const first = await raceDeadline(sync.tick(1_000), 2_500)
                expect(first, 'hung lsof must time out and release the tick latch').toBe('done')
                expect(reported).toEqual([])

                fs.writeFileSync(unblockFile, '1')
                // Same timestamp and unchanged presence folder: next tick must still retry and succeed.
                const second = await raceDeadline(sync.tick(1_000), 2_500)
                expect(second).toBe('done')
                expect(reported).toEqual([{ terminalId: 'term-agy', id: UUID, command: 'agy --model flash' }])
            })
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })

    test('AgySessionSync recovers even when a grandchild keeps stdout open after SIGKILL', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t433-agy-pipe-'))
        const dataDir = path.join(root, 'agy-data')
        const presence = path.join(dataDir, 'presence')
        const binDir = path.join(root, 'bin')
        const unblockFile = path.join(root, 'unblock')
        const pidFile = path.join(root, 'sleep.pid')
        fs.mkdirSync(presence, { recursive: true })
        fs.mkdirSync(binDir, { recursive: true })

        const lockPath = path.join(fs.realpathSync(presence), `${UUID}.lock`)
        fs.writeFileSync(lockPath, '')

        const lsofStub = path.join(binDir, 'lsof')
        fs.writeFileSync(
            lsofStub,
            `#!/bin/sh
if [ ! -f "${unblockFile}" ]; then
  /bin/sleep 30 &
  echo $! > "${pidFile}"
  wait
fi
printf 'p200\\nn%s\\n' "${lockPath}"
`,
            { mode: 0o755 }
        )

        const reported: Array<{ terminalId: string; id: string; command: string }> = []
        const sync = new AgySessionSync({
            dataDir: () => dataDir,
            ptyPids: () => new Map([[100, 'term-agy']]),
            processes: async () => [{ pid: 200, ppid: 100, args: 'agy --model flash' }],
            execTimeoutMs: 800,
            onConversation: (terminalId, id, command) => reported.push({ terminalId, id, command })
        })

        try {
            await withStubBin(binDir, async () => {
                const first = await raceDeadline(sync.tick(1_000), 2_500)
                expect(first, 'lsof whose child keeps stdout open must still settle and release the latch').toBe('done')
                expect(reported).toEqual([])

                fs.writeFileSync(unblockFile, '1')
                const second = await raceDeadline(sync.tick(1_000), 2_500)
                expect(second).toBe('done')
                expect(reported).toEqual([{ terminalId: 'term-agy', id: UUID, command: 'agy --model flash' }])
            })
        } finally {
            if (fs.existsSync(pidFile)) {
                const pid = Number(fs.readFileSync(pidFile, 'utf-8').trim())
                if (pid > 1) {
                    try { process.kill(pid, 'SIGKILL') } catch {}
                }
            }
            fs.rmSync(root, { recursive: true, force: true })
        }
    })

    test('AgySessionSync and ClaudeSessionSync settle via hard timer when a child never closes after SIGKILL', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t433-uninterruptible-'))
        const dataDir = path.join(root, 'agy-data')
        const presence = path.join(dataDir, 'presence')
        const configDir = path.join(root, 'claude')
        const sessionsDir = path.join(configDir, 'sessions')
        fs.mkdirSync(presence, { recursive: true })
        fs.mkdirSync(sessionsDir, { recursive: true })

        const lockPath = path.join(fs.realpathSync(presence), `${UUID}.lock`)
        fs.writeFileSync(lockPath, '')

        const childPid = process.pid
        const shellPid = 999992
        fs.writeFileSync(
            path.join(sessionsDir, `${childPid}.json`),
            JSON.stringify({ pid: childPid, sessionId: UUID, startedAt: 12345 })
        )

        let agyCalls = 0
        const agySignals: Array<NodeJS.Signals | number | undefined> = []
        const agyLateCbs: Array<() => void> = []
        const agyExec: ExecFileFn = (_file, _args, _opts, cb) => {
            agyCalls++
            if (agyCalls === 1) {
                agyLateCbs.push(() => cb(null, `p200\nn${lockPath}\n`, ''))
                return {
                    kill: (sig) => { agySignals.push(sig); return true },
                    stdout: null,
                    stderr: null
                }
            }
            setTimeout(() => cb(null, `p200\nn${lockPath}\n`, ''), 10)
            return { kill: () => true, stdout: null, stderr: null }
        }

        let claudeCalls = 0
        const claudeSignals: Array<NodeJS.Signals | number | undefined> = []
        const claudeLateCbs: Array<() => void> = []
        const claudeExec: ClaudeExecFileFn = (_file, _args, _opts, cb) => {
            claudeCalls++
            if (claudeCalls === 1) {
                claudeLateCbs.push(() => cb(null, `${childPid} ${shellPid}\n`, ''))
                return {
                    kill: (sig) => { claudeSignals.push(sig); return true },
                    stdout: null,
                    stderr: null
                }
            }
            setTimeout(() => cb(null, `${childPid} ${shellPid}\n`, ''), 10)
            return { kill: () => true, stdout: null, stderr: null }
        }

        const agyReported: string[] = []
        const agySync = new AgySessionSync({
            dataDir: () => dataDir,
            ptyPids: () => new Map([[100, 'term-agy']]),
            processes: async () => [{ pid: 200, ppid: 100, args: 'agy' }],
            execTimeoutMs: 150,
            exec: agyExec,
            onConversation: (_tid, id) => agyReported.push(id)
        })

        const claudeReported: string[] = []
        const claudeSync = new ClaudeSessionSync({
            configDir: () => configDir,
            ptyPids: () => new Map([[shellPid, 'term-claude']]),
            execTimeoutMs: 150,
            exec: claudeExec,
            onConversation: (_tid, id) => claudeReported.push(id)
        })

        try {
            const [agyFirst, claudeFirst] = await Promise.all([
                raceDeadline(agySync.tick(1_000), 2_500),
                raceDeadline(claudeSync.tick(), 2_500)
            ])
            expect(agyFirst, 'Agy hard timer must settle even when callback never fires').toBe('done')
            expect(claudeFirst, 'Claude hard timer must settle even when callback never fires').toBe('done')
            expect(agySignals).toContain('SIGKILL')
            expect(claudeSignals).toContain('SIGKILL')
            expect(agyReported).toEqual([])
            expect(claudeReported).toEqual([])

            // Late callbacks arriving after the hard timer fired must be ignored.
            expect(agyLateCbs).toHaveLength(1)
            expect(claudeLateCbs).toHaveLength(1)
            for (const cb of agyLateCbs) cb()
            for (const cb of claudeLateCbs) cb()
            expect(agyReported).toEqual([])
            expect(claudeReported).toEqual([])

            await agySync.tick(1_000)
            await claudeSync.tick()
            expect(agyReported).toEqual([UUID])
            expect(claudeReported).toEqual([UUID])
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })

    test('AgySessionSync releases latch and retries on next tick when openFiles rejects', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t433-agy-err-'))
        const dataDir = path.join(root, 'agy-data')
        const presence = path.join(dataDir, 'presence')
        fs.mkdirSync(presence, { recursive: true })
        const lockPath = path.join(fs.realpathSync(presence), `${UUID}.lock`)
        fs.writeFileSync(lockPath, '')

        let calls = 0
        const reported: string[] = []
        const sync = new AgySessionSync({
            dataDir: () => dataDir,
            ptyPids: () => new Map([[100, 'term-agy']]),
            processes: async () => [{ pid: 200, ppid: 100, args: 'agy' }],
            openFiles: async () => {
                calls++
                if (calls === 1) throw new Error('lsof failed')
                return [lockPath]
            },
            onConversation: (_tid, id) => reported.push(id)
        })

        try {
            await sync.tick(1_000)
            expect(reported).toEqual([])

            await sync.tick(1_000)
            expect(calls).toBe(2)
            expect(reported).toEqual([UUID])
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })

    test('ClaudeSessionSync recovers after a hung ps stub and reports on the next tick', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t433-claude-'))
        const configDir = path.join(root, 'claude')
        const sessionsDir = path.join(configDir, 'sessions')
        const binDir = path.join(root, 'bin')
        const unblockFile = path.join(root, 'unblock')
        fs.mkdirSync(sessionsDir, { recursive: true })
        fs.mkdirSync(binDir, { recursive: true })

        const childPid = process.pid
        const shellPid = 999991
        fs.writeFileSync(
            path.join(sessionsDir, `${childPid}.json`),
            JSON.stringify({ pid: childPid, sessionId: UUID, startedAt: 12345 })
        )

        const psStub = path.join(binDir, 'ps')
        fs.writeFileSync(
            psStub,
            `#!/bin/sh
if [ ! -f "${unblockFile}" ]; then
  exec /bin/sleep 6
fi
printf '%d %d\\n' ${childPid} ${shellPid}
`,
            { mode: 0o755 }
        )

        const reported: Array<{ terminalId: string; id: string }> = []
        const sync = new ClaudeSessionSync({
            configDir: () => configDir,
            ptyPids: () => new Map([[shellPid, 'term-claude']]),
            execTimeoutMs: 800,
            onConversation: (terminalId, id) => reported.push({ terminalId, id })
        })

        try {
            await withStubBin(binDir, async () => {
                const first = await raceDeadline(sync.tick(), 2_500)
                expect(first, 'hung ps must time out and release the tick latch').toBe('done')
                expect(reported).toEqual([])

                fs.writeFileSync(unblockFile, '1')
                const second = await raceDeadline(sync.tick(), 2_500)
                expect(second).toBe('done')
                expect(reported).toEqual([{ terminalId: 'term-claude', id: UUID }])
            })
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })
})
