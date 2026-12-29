import childProcess from 'child_process'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Readable } from 'stream'
import { test, expect } from '@playwright/test'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { CHECK_SENTINEL, checkRemoteHost } from '../../src/main/RemoteHostCheck'
import type { RemoteHostCheckResult } from '../../src/shared/remoteHosts'

/**
 * T1537 (unit) — a Check of a remote host that is not through in time keeps what the host has answered, and says that the
 * rest was not asked. The Control API and MCP answer as Settings does. `ssh` is a script that prints the host's lines; nothing
 * is connected to. Its time is up when the check has read all of them, not after a second: how fast the machine starts a
 * script does not count.
 */

const TIMEOUT_MS = 1_000
const HANGS = 'exec sleep 20'
let dir: string
test.beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1537-')) })
test.afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

/** The check with its time in the test's hands. It has to be put back before anything else runs, so nothing here awaits. */
const startCheck = (options: Parameters<typeof checkRemoteHost>[1]): { result: Promise<RemoteHostCheckResult>; stdout: Readable; timeIsUp: () => void } => {
    const { spawn } = childProcess
    const { setTimeout } = globalThis
    let stdout: Readable | undefined
    let timeIsUp: (() => void) | undefined
    try {
        childProcess.spawn = ((...given: Parameters<typeof spawn>) => {
            const child = spawn(...given)
            stdout = child.stdout!
            return child
        }) as typeof spawn
        globalThis.setTimeout = ((run: () => void, ms?: number) => {
            if (ms !== TIMEOUT_MS) return setTimeout(run, ms)
            timeIsUp = run
        }) as typeof setTimeout
        const result = checkRemoteHost('studio', { ...options, timeoutMs: TIMEOUT_MS })
        if (!stdout || !timeIsUp) throw new Error('the check runs ssh without a limit of time')
        return { result, stdout, timeIsUp }
    } finally {
        childProcess.spawn = spawn
        globalThis.setTimeout = setTimeout
    }
}

/** `answer` is what the host prints, then `end` is what the script does. Only one that hangs runs out of time. */
const check = (name: string, answer: string, end: string): Promise<RemoteHostCheckResult> => {
    const ssh = path.join(dir, name)
    fs.writeFileSync(`${ssh}.txt`, answer)
    fs.writeFileSync(ssh, `#!/bin/sh\ncat "$0.txt"\n${end}\n`, { mode: 0o755 })
    const { result, stdout, timeIsUp } = startCheck({ sshBinary: ssh })
    if (end === HANGS) {
        let unread = Buffer.byteLength(answer)
        if (unread === 0) timeIsUp()
        stdout.on('data', (chunk: Buffer) => { if ((unread -= chunk.length) === 0) timeIsUp() })
    }
    return result
}
const lines = (...rows: string[]): string => ['Welcome', CHECK_SENTINEL, ...rows, ''].join('\n')
const FIRST = ['cliManager=1.62.0', 'cliManagerSessions=ok', 'tmux=tmux 3.8', 'claude=2.1.356 (Claude Code)']

test('T1537 out of time: connected, with what was answered, and nothing said of the rest', async () => {
    const result = await check('hangs', lines(...FIRST), HANGS)
    expect(result).toEqual({
        connected: true, incomplete: true, cliManager: '1.62.0', cliManagerSessions: 'ok', tmux: 'tmux 3.8', claude: '2.1.356 (Claude Code)',
        codex: undefined, claudeLogin: 'unknown', tookMs: expect.any(Number)
    })
    expect(result).not.toHaveProperty('error')
})

test('T1537 a line that was cut in the middle is not read as an answer', async () => {
    expect(await check('cut', `${lines('tmux=tmux 3.8')}claude=2.`, HANGS)).toMatchObject({ connected: true, incomplete: true, tmux: 'tmux 3.8', claude: undefined })
    const probing = await check('probing', lines('cliManager=1.62.0'), HANGS)
    expect(probing).toMatchObject({ connected: true, incomplete: true, cliManager: '1.62.0' })
    expect(probing.cliManagerSessions).toBeUndefined()
})

test('T1537 the connection drops in the middle: the same', async () => {
    expect(await check('drops', lines(...FIRST), 'exit 255')).toMatchObject({ connected: true, incomplete: true, tmux: 'tmux 3.8', codex: undefined })
})

test('T1537 as before: an answer that is whole, and a host that never began to answer', async () => {
    const whole = await check('whole', lines(...FIRST, 'codex=-', 'claudeLogin=true'), 'exit 0')
    expect(whole).toMatchObject({ connected: true, codex: null, claudeLogin: 'logged-in' })
    expect(whole).not.toHaveProperty('incomplete')
    expect(await check('older', lines('cliManager=1.40.0', 'cliManagerSessions='), 'exit 0')).toMatchObject({ connected: true, cliManagerSessions: 'unknown' })
    const silent = await check('silent', 'Welcome\n', HANGS)
    expect(silent).toMatchObject({ connected: false, error: 'No answer within 1 s.' })
    expect(silent).not.toHaveProperty('reason')
    expect(await check('refused', '', 'echo "Permission denied (publickey)." >&2; exit 255')).toMatchObject({ connected: false, reason: 'permission-denied', error: 'SSH could not sign in with a key. Check the user and key in Terminal.' })
})

test('T1537 the Control API and MCP answer the same: what came, and a whole answer or none word for word as before', async () => {
    const took = { tookMs: expect.any(Number) }
    const known = { cliManager: '1.62.0', cliManagerSessions: 'ok', tmux: 'tmux 3.8', claude: '2.1.356 (Claude Code)' }
    const cases: Array<[string, string, string, Record<string, unknown>]> = [
        ['api-hangs', lines(...FIRST), HANGS, { connected: true, incomplete: true, ...known, claudeLogin: 'unknown', ...took }],
        ['api-silent', '', HANGS, { connected: false, error: 'No answer within 1 s.', ...took }],
        ['api-drops', lines(...FIRST), 'exit 255', { connected: true, incomplete: true, ...known, claudeLogin: 'unknown', ...took }],
        ['api-drops-early', lines('cliManager=1.62.0'), 'exit 255', { connected: true, incomplete: true, cliManager: '1.62.0', claudeLogin: 'unknown', ...took }],
        ['api-whole', lines(...FIRST, 'codex=-', 'claudeLogin=false', 'claudeAuth=none'), 'exit 0', { connected: true, ...known, codex: null, claudeLogin: 'logged-out', claudeAuthMethod: 'none', ...took }]
    ]
    await Promise.all(cases.map(async ([name, answer, end, expected]) => {
        const service = new ControlApiService({
            terminals: { events: new EventEmitter() },
            remoteHosts: () => [{ id: 'h1', name: 'Studio', target: 'studio', enabled: true, createdAt: 1 }],
            checkRemoteHost: (destination: string) => {
                expect(destination).toBe('studio')
                return check(name, answer, end)
            }
        } as unknown as ControlApiDeps)
        expect(JSON.parse(JSON.stringify(await service.checkRemoteHost('Studio'))).check, `${name} REST`).toEqual(expected)
        const call = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_host', arguments: { host: 'Studio' } } })
        const mcp = (await handleMcpBody(service, call, 't', 't', new AbortController().signal)) as { result: { content: { text: string }[] } }
        expect(JSON.parse(mcp.result.content[0].text).check, `${name} MCP`).toEqual(expected)
    }))
})
