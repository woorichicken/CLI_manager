import { expect, test } from '@playwright/test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLISessionTracker } from '../../src/main/CLISessionTracker'
import { CodexSessionLocator } from '../../src/main/CodexSessionLocator'

test('T2087 native Claude background commands leave the supplied conversation or job id alone', () => {
    const tracker = new CLISessionTracker()
    const commands = [
        'claude attach 0e27daaa',
        'claude agents --json',
        'claude logs worker',
        'claude respawn --all',
        'claude rm 0e27daaa',
        'claude stop worker',
        'claude kill 0e27daaa'
    ]
    const rewritten = commands.filter(command => tracker.rewriteCommand(command) !== null)
    expect(rewritten).toEqual([])
    expect(commands.filter(command => tracker.startsAgent(command))).toEqual([])
})

test('T2087 the skip list uses the command token, including quoted paths and aliases', () => {
    const tracker = new CLISessionTracker()
    tracker.setAliases({ c: 'claude' })
    expect(tracker.rewriteCommand('cd work && "/opt/Claude Code/claude" attach work')).toBeNull()
    expect(tracker.rewriteCommand('c logs work')).toBeNull()
    expect(tracker.rewriteCommand('claude "attach this file"')?.command).toMatch(/ --session-id [a-f0-9-]{36}$/)
    expect(tracker.rewriteCommand('claude --model haiku')?.cliToolName).toBe('claude')
    expect(tracker.rewriteCommand('claude update')).toBeNull()
    expect(tracker.rewriteCommand('claude --resume 00000000-0000-4000-8000-000000002087')).toBeNull()
})

test('T2087 quoted first prompts remain one argument through a shell alias', () => {
    const tracker = new CLISessionTracker()
    tracker.setAliases({ cl: 'claude' })
    for (const command of ['cl "stop the server"', "cl 'attach this file'", 'cl logs\\ worker']) {
        expect(tracker.startsAgent(command), command).toBe(true)
        expect(tracker.rewriteCommand(command)?.command, command).toMatch(/ --session-id [a-f0-9-]{36}$/)
    }
})

test('T2087 existing alias commands keep their launch classification', () => {
    const tracker = new CLISessionTracker()
    tracker.setAliases({
        cl: 'claude', co: 'claude --model haiku',
        cr: 'claude --resume', cp: 'claude --print', up: 'claude update',
        setup: 'git status && claude', wrapped: 'env NAME=value claude', blank: ' '
    })
    const expected = new Map([
        ['cl', true],
        ['cl --continue', false],
        ['cl --model haiku', true],
        ['cl agents --json', false],
        ['co "ordinary first prompt"', true],
        ['cr 00000000-0000-4000-8000-000000002087', false],
        ['cp "one response"', false],
        ['up', false],
        ['"cl" ordinary prompt', false],
        ['setup ordinary prompt', false],
        ['wrapped ordinary prompt', false],
        ['blank claude ordinary prompt', true],
        ['cd work && cl ordinary prompt', true]
    ])
    for (const [command, injects] of expected) {
        expect(tracker.startsAgent(command), command).toBe(injects)
        expect(tracker.rewriteCommand(command) !== null, command).toBe(injects)
    }
})

test('T2087 a Claude alias with a flag-like prompt value still opens a tracked conversation', () => {
    const tracker = new CLISessionTracker()
    tracker.setAliases({ ca: "claude --append-system-prompt '--resume'" })

    const command = 'ca "ordinary prompt for this conversation"'
    expect(tracker.rewriteCommand(command)).toMatchObject({
        cliToolName: 'claude',
        baseCommand: command,
        command: expect.stringMatching(/ --session-id [a-f0-9-]{36}$/)
    })
})

test('T2087 a Codex alias with a quoted directory still attaches to a recently written resume rollout', async () => {
    const home = mkdtempSync(join(tmpdir(), 'clim-t2087-'))
    const cwd = join(home, 'project with spaces')
    const id = '00000000-0000-4000-8000-000000002087'
    const previousStart = new Date(2026, 11, 30, 12)
    const startedAt = previousStart.getTime() + 500
    const folder = join(home, 'sessions', '2026', '12', '30')
    const rollout = join(folder, 'rollout-' + id + '.jsonl')
    const stops: Array<() => void> = []
    const recorded: string[] = []
    try {
        mkdirSync(cwd)
        mkdirSync(folder, { recursive: true })
        writeFileSync(rollout, JSON.stringify({
            type: 'session_meta',
            payload: { id, cwd, timestamp: previousStart.toISOString(), source: 'cli', originator: 'codex-tui' }
        }) + '\n')

        const locator = new CodexSessionLocator(home, {
            now: () => startedAt,
            findProcess: async () => ({ pid: 2, startedAt }),
            heldRollouts: async () => [rollout],
            isAlive: () => true,
            pollMs: 10_000
        })
        const tracker = new CLISessionTracker()
        tracker.setAliases({ cx: 'codex -C "' + cwd + '"' })
        tracker.onCodexStarted = (terminalId) => {
            stops.push(locator.watch(cwd, startedAt, (found) => recorded.push(found), { terminalId, shellPid: 1 }))
        }
        tracker.onCodexResumed = (_terminalId, found) => {
            if (found === id && locator.exists(found)) recorded.push(found)
        }
        tracker.noteOutput('terminal', '\x1b[JREADY> \x1b[K\x1b[?2004h')
        const command = 'cx resume ' + id
        for (const key of command + '\r') {
            tracker.processInput('terminal', key, (start) => tracker.submitToShell('terminal', start.typed, key, () => undefined))
        }
        await locator['poll']()
        expect(recorded).toEqual([id])
    } finally {
        stops.forEach(stop => stop())
        rmSync(home, { recursive: true, force: true })
    }
})

test('T2087 a command entered while the aliases are still being read is told as what it turns out to be', () => {
    const asTyped = ['codex attach 0e27daaa']
    for (const [alias, told] of [['claude', []], ['codex --search', asTyped], ['command codex', asTyped], ['env NAME=value codex', asTyped], ['claude update && codex', asTyped]] as const) {
        const tracker = new CLISessionTracker()
        const written: string[] = []
        const codexStarts: string[] = []
        const claudeStarts: string[] = []
        tracker.onCodexStarted = (_terminalId, command) => { codexStarts.push(command) }
        tracker.onSessionDetected = ({ baseCommand }) => { claudeStarts.push(baseCommand) }
        tracker.noteOutput('terminal', '\x1b[JREADY> \x1b[K\x1b[?2004h')
        for (const key of 'codex attach 0e27daaa\r') {
            tracker.processInput('terminal', key, (start) => {
                tracker.setAliases({ codex: alias })
                tracker.submitToShell('terminal', start.typed, key, (data) => { written.push(data) })
            })
        }
        expect({ written, codexStarts, claudeStarts }, alias).toEqual({ written: ['\r'], codexStarts: told, claudeStarts: [] })
    }
})
