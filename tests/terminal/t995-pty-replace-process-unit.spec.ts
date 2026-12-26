import { test, expect } from '@playwright/test'
import { execFileSync, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { APP_ROOT } from './helpers'
import { OwnProcesses } from './fixtures/own-processes'

/**
 * T995 — the native calls a process needs to exec a newer build of itself while its ptys live on (decision 0023, stage 2;
 * patches/node-pty@1.0.0.patch): keepExitStatus · watch · replaceProcess. Run in the app's Electron as Node, no app.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const script = path.join(__dirname, 'fixtures/pty-replace-process.cjs')
const own = new OwnProcesses()

test.afterEach(() => own.stop())

async function run(mode: string, env: Record<string, string> = {}): Promise<any[]> {
    const child = spawn(electronBinary, [script, mode], {
        env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: '1', NODE_NO_WARNINGS: '1', T995_ROOT: APP_ROOT },
        stdio: ['ignore', 'pipe', 'pipe']
    })
    own.add(child.pid!)
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    const code = await new Promise((resolve) => child.once('close', (c, signal) => resolve(signal ?? c)))
    expect(code, err).toBe(0)
    return out.split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

test('exit codes and signals are the same with and without keepExitStatus', async () => {
    const [{ before, after }] = await run('exits')
    expect(before.map((e: any) => [e.exitCode, e.signal])).toEqual([[0, 0], [7, 0], [0, 15]])
    expect(after).toEqual(before)
})

test('watching a process that is not a child answers -1', async () => {
    expect(await run('notOurs')).toEqual([{ exitCode: -1, signal: 0 }])
})

/** macOS lets a debugger attach only to a program signed to allow it: a copy of this Node, signed so. */
function debuggee(dir: string): { file: string; libs: string } {
    const node = fs.realpathSync(execFileSync('/usr/bin/which', ['node'], { encoding: 'utf8' }).trim())
    const file = path.join(dir, 'debuggee')
    const entitlements = path.join(dir, 'entitlements.plist')
    fs.copyFileSync(node, file)
    fs.chmodSync(file, 0o755)
    fs.writeFileSync(
        entitlements,
        '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.get-task-allow</key><true/></dict></plist>'
    )
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--entitlements', entitlements, file], { stdio: 'ignore' })
    return { file, libs: path.join(path.dirname(node), '../lib') }
}

async function runDebugged(mode: string): Promise<any> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't995-'))
    try {
        const python = execFileSync('/usr/bin/which', ['python3'], { encoding: 'utf8' }).trim()
        const { file, libs } = debuggee(dir)
        const [answer] = await run(mode, { PYTHON: python, DEBUGGEE: file, DEBUGGEE_LIBS: libs })
        test.skip('refused' in answer, `this machine lets no debugger attach: ${answer.refused}`)
        return answer
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
}

test('a shell with a debugger on it does not read as ended when another shell ends', async () => {
    expect(await runDebugged('debugged')).toEqual({ heardWhileDebugged: null, answered: true, exit: { exitCode: 7, signal: 0 } })
})

test('a shell that ended while a debugger holds it gives its exit code across the exec', async () => {
    expect(await runDebugged('debuggedEnd')).toEqual({ exitCode: 7, signal: 0 })
})

test('a shell goes on across the exec: same pid, input, output, size and exit code', async () => {
    expect(await run('handover')).toEqual([{ samePid: true, answered: true, resized: true, exit: { exitCode: 42, signal: 0 } }])
})

test('an exec that cannot happen returns its errno and leaves everything as it was', async () => {
    const ENOENT = 2
    const EBADF = 9
    expect(await run('refused')).toEqual([
        { missing: ENOENT, badFd: EBADF, answered: true, heardHup: true },
        // The descriptor went back to close-on-exec: a later exec that does not name it closes it.
        { openInNext: false }
    ])
})

test('no exit code is lost for shells that end around an exec', async () => {
    const HOPS = 30
    const [{ right, wrong }] = await run('race', { HOPS: String(HOPS) })
    expect(wrong).toEqual([])
    expect(right).toBe(HOPS * 20)
})
