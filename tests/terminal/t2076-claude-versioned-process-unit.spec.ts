import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { commandAgent } from '../../src/shared/agentCommand'
import { TerminalManager } from './fixtures/terminal-manager'
import { classifyAgentProcess, codexResumeFromArgv, parseAgentProcesses, parseCodexResume, selectForegroundAgentProcess, type AgentProcess } from '../../src/main/CodexSessionLocator'

const INSTALLED = '.local/share/claude/versions/2.1.357'
const BINARY = path.join(os.homedir(), INSTALLED)
const ID = '00000000-0000-0000-0000-000000000001'
const HOME = process.env.HOME

test.afterEach(() => { process.env.HOME = HOME })

function processRow(command: string, argv = command): AgentProcess {
    return { pid: 23, ppid: 22, pgid: 22, tpgid: 22, startedAt: 1, command, argv }
}

test('T2076 chooses the versioned Claude executable in the PTY foreground group', () => {
    const started = 'Mon Dec 28 00:00:00 2026'
    const rows = parseAgentProcesses([
        `21 1 21 22 ${started} /bin/zsh`,
        `22 21 22 22 ${started} /usr/bin/env`,
        `23 22 22 22 ${started} ${BINARY} --resume ${ID}`
    ].join('\n'))!
    expect(rows).toHaveLength(3)
    expect(classifyAgentProcess(rows[2])).toBe('claude')
    expect(selectForegroundAgentProcess(rows, 21)).toEqual(rows[2])
})

test('T2076 recognizes only the direct Claude version path', () => {
    expect(classifyAgentProcess(processRow('/fixture/claude'))).toBe('claude')
    expect(classifyAgentProcess(processRow(BINARY))).toBe('claude')
    for (const other of [
        path.join(path.dirname(os.homedir()), 'someone-else', INSTALLED),
        path.join('/Users/Shared', INSTALLED),
        path.join('/Users/shared', INSTALLED),
        path.join(os.homedir(), 'project', INSTALLED),
        '/fixture/claude/versions/2.1.357',
        '/fixture/xlocal/share/claude/versions/2.1.357',
        BINARY + '/helper',
        BINARY + '-helper'
    ]) {
        expect(classifyAgentProcess(processRow(other)), other).toBeNull()
    }
    for (const launcher of ['/usr/bin/env', '/usr/bin/node']) {
        expect(classifyAgentProcess(processRow(launcher, `${launcher} ${BINARY}`))).toBeNull()
    }
})

test('T2076 the Claude version path does not match Codex resume verification', () => {
    expect(parseCodexResume([BINARY, 'resume', ID])).toBeNull()
    expect(codexResumeFromArgv(`${BINARY} resume ${ID}`)).toBeNull()
    expect(parseCodexResume(['codex', 'resume', ID])).toEqual({ id: ID, baseCommand: 'codex' })
    expect(codexResumeFromArgv(`codex resume ${ID}`)).toBe(ID)
})

test('T2076 a scheduled run still reaches a bot started by the versioned path', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2076-'))
    process.env.HOME = home
    const command = path.join(os.homedir(), INSTALLED)
    fs.mkdirSync(path.dirname(command), { recursive: true })
    fs.symlinkSync(process.execPath, command)
    const child = spawn('python3', ['-I', path.join(__dirname, 'fixtures/shell-pty.py'), command, '-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'pipe', 'inherit'] })
    try {
        let out = ''
        child.stdout.setEncoding('utf8').on('data', (data: string) => (out += data))
        await expect.poll(() => /^\d+\n/.test(out)).toBe(true)
        const manager = new TerminalManager()
        ;(manager as unknown as { terminals: Map<string, unknown> }).terminals.set('s', { pid: Number(/^\d+/.exec(out)![0]) })
        await expect.poll(() => manager.foregroundBotProcess('s', command, commandAgent(command)), { timeout: 20_000 }).toMatch(/^\d+:\d+$/)
        expect(await manager.foregroundBotProcess('s', '/fixture/other', commandAgent('/fixture/other'))).toBeNull()
        expect(await manager.foregroundBotProcess('s', command, 'codex')).toBeNull()
    } finally {
        const closed = new Promise((resolve) => child.once('close', resolve))
        child.stdin.end()
        await closed
        fs.rmSync(home, { recursive: true, force: true })
    }
})

test('T2076 a scheduled run for a script does not reach a Claude run by the same Node', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2076-'))
    fs.symlinkSync(process.execPath, path.join(home, 'node'))
    fs.writeFileSync(path.join(home, 'claude'), 'setInterval(() => {}, 1000)')
    const child = spawn('python3', ['-I', path.join(__dirname, 'fixtures/shell-pty.py'), path.join(home, 'node'), path.join(home, 'claude')], { stdio: ['pipe', 'pipe', 'inherit'] })
    try {
        let out = ''
        child.stdout.setEncoding('utf8').on('data', (data: string) => (out += data))
        await expect.poll(() => /^\d+\n/.test(out)).toBe(true)
        const manager = new TerminalManager()
        ;(manager as unknown as { terminals: Map<string, unknown> }).terminals.set('s', { pid: Number(/^\d+/.exec(out)![0]) })
        await expect.poll(() => manager.foregroundBotProcess('s', 'claude', 'claude'), { timeout: 20_000 }).toMatch(/^\d+:\d+$/)
        const script = 'node /fixture/agent.js'
        expect(await manager.foregroundBotProcess('s', script, commandAgent(script))).toBeNull()
    } finally {
        const closed = new Promise((resolve) => child.once('close', resolve))
        child.stdin.end()
        await closed
        fs.rmSync(home, { recursive: true, force: true })
    }
})

test('T2076 a scheduled run still reaches a program of the bot\'s own that runs Claude by the versioned path', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2076-'))
    process.env.HOME = home
    const claude = path.join(os.homedir(), INSTALLED), node = path.join(home, 'node'), wrapper = path.join(home, 'wrapper.js')
    fs.mkdirSync(path.dirname(claude), { recursive: true })
    for (const link of [claude, node]) fs.symlinkSync(process.execPath, link)
    fs.writeFileSync(wrapper, `const child = require('child_process').spawn(${JSON.stringify(claude)}, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' }); console.log('child ' + child.pid)`)
    const child = spawn('python3', ['-I', path.join(__dirname, 'fixtures/shell-pty.py'), node, wrapper], { stdio: ['pipe', 'pipe', 'inherit'] })
    let out = ''
    const inner = () => Number(/child (\d+)/.exec(out)?.[1])
    const running = () => { try { return process.kill(inner(), 0) } catch { return false } }
    try {
        child.stdout.setEncoding('utf8').on('data', (data: string) => (out += data))
        await expect.poll(() => inner() > 0 && running()).toBe(true)
        const manager = new TerminalManager()
        ;(manager as unknown as { terminals: Map<string, unknown> }).terminals.set('s', { pid: Number(/^\d+/.exec(out)![0]) })
        const command = `node ${wrapper}`
        await expect.poll(() => manager.foregroundBotProcess('s', command, commandAgent(command)), { timeout: 20_000 }).toMatch(/^\d+:\d+$/)
        expect(await manager.foregroundBotProcess('s', '/fixture/other', commandAgent('/fixture/other'))).toBeNull()
    } finally {
        const closed = new Promise((resolve) => child.once('close', resolve))
        child.stdin.end()
        await closed
        if (inner() > 0) await expect.poll(running).toBe(false)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
