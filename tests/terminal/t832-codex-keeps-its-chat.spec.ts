import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, termText, writeToTerminal, LaunchResult } from './helpers'

/**
 * T832 — fb-1222 35fde12b · b904a960 in the real app: a Codex terminal runs `claude` as a tool, and its saved
 * conversation stays the Codex one. `codex` here is a node script that starts two sleeping children; the test
 * writes the registry files Claude Code 2.1.355 writes for a TUI and for `claude -p`.
 */

const CODEX_ID = '83283283-0000-0000-0000-000000000001'
const TUI_ID = '83283283-0000-0000-0000-000000000002'
const PRINT_ID = '83283283-0000-0000-0000-000000000003'
const OWN_ID = '83283283-0000-0000-0000-000000000004'

test('T832 Claude run by Codex does not take over the terminal\'s Chat', async () => {
    test.setTimeout(120_000)
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t832-')))
    const home = path.join(dir, 'home')
    const claudeConfig = path.join(dir, 'claude')
    const codexHome = path.join(dir, 'codex-home')
    const bin = path.join(dir, 'bin')
    for (const d of [home, bin, path.join(claudeConfig, 'sessions')]) fs.mkdirSync(d, { recursive: true })
    const day = path.join(codexHome, 'sessions', '2026', '12', '22')
    fs.mkdirSync(day, { recursive: true })
    fs.writeFileSync(path.join(day, `rollout-2026-12-22T11-00-00-${CODEX_ID}.jsonl`),
        JSON.stringify({ timestamp: '2026-12-22T02:00:00.000Z', type: 'session_meta', payload: { id: CODEX_ID, timestamp: '2026-12-22T02:00:00.000Z', cwd: dir, originator: 'codex-tui', source: 'cli' } }) + '\n' +
        JSON.stringify({ timestamp: '2026-12-22T02:00:01.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'T832 hello codex' } }) + '\n')
    fs.writeFileSync(path.join(bin, 'codex'), `#!/usr/bin/env node
const { spawn } = require('child_process')
const a = spawn('sleep', ['300']), b = spawn('sleep', ['300'])
console.log('T832-TUI=' + a.pid + ' T832-PRINT=' + b.pid)
process.on('SIGINT', () => { a.kill(); b.kill(); process.exit(0) })
setInterval(() => {}, 1000)
`, { mode: 0o755 })
    fs.writeFileSync(path.join(home, '.zshrc'), `export PATH='${bin}':"$PATH"\nPROMPT='T832> '\nunset HISTFILE\n`)

    const register = (pid: number, sessionId: string, entrypoint: string): void =>
        fs.writeFileSync(path.join(claudeConfig, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, startedAt: Date.now(), kind: 'interactive', entrypoint }))
    let ctx: LaunchResult | null = null
    try {
        ctx = await launchAppWithWorkspaces([{
            id: 'ws', name: 'T832WS', path: dir,
            sessions: [{ id: 's-codex', name: 'T832 codex', cliSessionId: CODEX_ID, cliToolName: 'codex', cliCommand: 'codex' }]
        }], { env: { HOME: home, ZDOTDIR: home, CLAUDE_CONFIG_DIR: claudeConfig, CODEX_HOME: codexHome, CLIMANAGER_HOME: path.join(dir, 'manager'), CLIMANAGER_CLAUDE_SYNC_MS: '300' } })
        const saved = (): { cliSessionId?: string; cliToolName?: string } =>
            JSON.parse(fs.readFileSync(path.join(ctx!.userDataDir, 'config.json'), 'utf8')).workspaces.find((w: { id: string }) => w.id === 'ws').sessions[0]
        await ctx.page.locator('[data-session-item="s-codex"]').click()
        await expect.poll(() => termText(ctx!.page, 's-codex'), { timeout: 30_000 }).toMatch(/T832-PRINT=\d+/)
        const text = await termText(ctx.page, 's-codex')
        const tui = Number(text.match(/T832-TUI=(\d+)/)?.[1])
        const print = Number(text.match(/T832-PRINT=(\d+)/)?.[1])
        await expect.poll(() => saved().cliSessionId, { timeout: 10_000 }).toBe(CODEX_ID)

        register(print, PRINT_ID, 'sdk-cli')
        await ctx.page.waitForTimeout(1500)
        expect.soft(saved(), 'after `claude -p` ran under Codex').toMatchObject({ cliSessionId: CODEX_ID, cliToolName: 'codex' })
        fs.rmSync(path.join(claudeConfig, 'sessions', `${print}.json`))
        register(tui, TUI_ID, 'cli')
        await ctx.page.waitForTimeout(1500)
        expect.soft(saved(), 'after an interactive claude ran under Codex').toMatchObject({ cliSessionId: CODEX_ID, cliToolName: 'codex' })

        await ctx.page.getByTestId('view-toggle-chat').click()
        await ctx.page.waitForTimeout(2500)
        if (process.env.T832_SHOTS) await ctx.page.screenshot({ path: path.join(process.env.T832_SHOTS, `35fde12b-chat-${process.env.T832_LABEL ?? 'after'}.png`) })
        await expect.soft(ctx.page.locator('.chat-scroll:visible')).toContainText('T832 hello codex')
        await ctx.page.getByTestId('view-toggle-terminal').click()

        // Codex ends and the person starts Claude in the same shell: that one is the terminal's.
        await writeToTerminal(ctx.page, 's-codex', '\x03')
        await writeToTerminal(ctx.page, 's-codex', 'sleep 300 & echo T832-OWN=$!\r')
        await expect.poll(() => termText(ctx!.page, 's-codex'), { timeout: 10_000 }).toMatch(/T832-OWN=\d+/)
        register(Number((await termText(ctx.page, 's-codex')).match(/T832-OWN=(\d+)/)?.[1]), OWN_ID, 'cli')
        await expect.poll(() => saved().cliSessionId, { timeout: 10_000 }).toBe(OWN_ID)
        await writeToTerminal(ctx.page, 's-codex', 'kill %1\r')
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
