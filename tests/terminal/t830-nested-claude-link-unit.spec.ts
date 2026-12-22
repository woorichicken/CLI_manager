import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ClaudeSessionSync, type ProcessRow } from '../../src/main/ClaudeSessionSync'

/**
 * T830 — fb-1222 35fde12b · b904a960: the Chat of a Codex terminal moved to a Claude that Codex ran as a tool.
 * Registry shapes as written by Claude Code 2.1.355 on 2026-12-22: `claude -p` says kind "interactive" and
 * entrypoint "sdk-cli", the TUI says entrypoint "cli".
 */

const SHELL = 100
const CLAUDE_ID = '83083083-0000-0000-0000-000000000001'

test.describe('T830 which Claude is the terminal\'s conversation', () => {
    let dir: string
    test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t830-')) })
    test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

    async function linked(entry: Record<string, unknown>, chain: Array<[pid: number, ppid: number, argv: string]>): Promise<string[]> {
        fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true })
        // the registry pid has to be alive: this test's own stands in for Claude
        fs.writeFileSync(path.join(dir, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: CLAUDE_ID, startedAt: 1, ...entry }))
        const reported: string[] = []
        const sync = new ClaudeSessionSync({
            configDir: () => dir,
            ptyPids: () => new Map([[SHELL, 's1']]),
            processes: async () => new Map<number, ProcessRow>(chain.map(([pid, ppid, argv]) => [pid, { ppid, argv }])),
            onConversation: (_terminal, id) => reported.push(id)
        })
        await sync.tick()
        return reported
    }
    const tui = { kind: 'interactive', entrypoint: 'cli' }
    const print = { kind: 'interactive', entrypoint: 'sdk-cli' }

    test('Claude typed in the shell, or through a wrapper script, is', async () => {
        expect(await linked(tui, [[process.pid, SHELL, 'claude'], [SHELL, 1, '-zsh']])).toEqual([CLAUDE_ID])
        expect(await linked(tui, [[process.pid, 200, 'claude'], [200, SHELL, '/bin/sh /usr/local/bin/cldy'], [SHELL, 1, '-zsh']])).toEqual([CLAUDE_ID])
        expect(await linked({ kind: 'interactive' }, [[process.pid, SHELL, 'claude'], [SHELL, 1, '-zsh']]), 'an older registry has no entrypoint').toEqual([CLAUDE_ID])
    })

    test('a one-shot `claude -p` is not, wherever it runs', async () => {
        expect(await linked(print, [[process.pid, SHELL, 'claude -p review'], [SHELL, 1, '-zsh']])).toEqual([])
        expect(await linked(print, [[process.pid, 200, 'claude -p review'], [200, SHELL, 'codex'], [SHELL, 1, '-zsh']])).toEqual([])
    })

    for (const agent of ['codex --dangerously-bypass-approvals-and-sandbox', '/opt/homebrew/bin/codex', 'node /opt/homebrew/bin/codex', 'agy --model x', '/usr/local/bin/opencode']) {
        test(`an interactive Claude that «${agent}» started is not`, async () => {
            expect(await linked(tui, [[process.pid, 200, 'claude'], [200, SHELL, agent], [SHELL, 1, '-zsh']])).toEqual([])
            expect(await linked({ kind: 'interactive' }, [[process.pid, 200, 'claude'], [200, SHELL, agent], [SHELL, 1, '-zsh']]), 'registered without an entrypoint').toEqual([])
            expect(await linked(tui, [[process.pid, 201, 'claude'], [201, 200, '/bin/zsh -lc claude'], [200, SHELL, agent], [SHELL, 1, '-zsh']])).toEqual([])
        })
    }

    test('a folder or an argument named codex does not count as an agent', async () => {
        expect(await linked(tui, [[process.pid, 200, 'claude'], [200, SHELL, '/bin/sh /work/codex/start.sh codex'], [SHELL, 1, '-zsh']])).toEqual([CLAUDE_ID])
    })
})
