import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launchAppWithWorkspaces, closeApp, termText, REPO_ROOT } from './helpers'

test('T1957 only a restored Claude in a known non-home repository answers the repository question', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'repo-')))
    const repo = path.join(home, 'project')
    const config = path.join(home, '.claude')
    const command = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --claude-trust --repository`
    const restored = (id: string, cwd: string, cliSessionId: string) => {
        fs.mkdirSync(cwd, { recursive: true })
        fs.writeFileSync(path.join(config, 'projects', 'seed', cliSessionId + '.jsonl'), '{"type":"seed"}\n')
        return { id, name: id, cwd, initialCommand: command, cliCommand: command, cliSessionId, cliToolName: 'claude' }
    }
    try {
        fs.mkdirSync(path.join(config, 'projects', 'seed'), { recursive: true })
        for (const folder of [home, repo]) execFileSync('git', ['init', '-q', folder])
        execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'seed', '--allow-empty'])
        execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '--detach', 'linked'])
        const ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'Repo', path: repo, sessions: [
            restored('restored', path.join(repo, 'linked'), '22222222-3333-4444-5555-666666666666'),
            restored('home', path.join(home, 'other'), '22222222-3333-4444-5555-777777777777'),
            { id: 'fresh', name: 'fresh', cwd: path.join(repo, 'linked'), initialCommand: command }
        ] }], { env: { HOME: home, ZDOTDIR: home, CLAUDE_CONFIG_DIR: config, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') } })
        try {
            for (const id of ['home', 'fresh']) await expect.poll(() => termText(ctx.page, id)).toContain('Yes, I trust this repository')
            await expect.poll(() => termText(ctx.page, 'restored'), { timeout: 15_000 }).toContain('TRUSTED')
            for (const id of ['home', 'fresh']) expect(await termText(ctx.page, id)).not.toMatch(/TRUSTED|EXITED/)
            expect(ctx.pageErrors).toEqual([])
        } finally {
            await closeApp(ctx)
        }
    } finally {
        fs.rmSync(home, { recursive: true, force: true })
    }
})
