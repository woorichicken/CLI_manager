import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { newRepo, newRoot } from './fixtures/git-shapes'

/**
 * T2081 in the app — six workspaces whose `.git/config` does not open any more (a pipe stands for a file macOS holds):
 * the app still reads its own files, names the other folders, and says in its log what was late.
 */

const LATE_MS = 500
const KILL_MS = 3000

let root = ''
let ctx: LaunchResult | null = null
let pipes: string[] = []

test.beforeEach(() => { root = newRoot() })
test.afterEach(async () => {
    const ends = pipes.map((pipe) => {
        const end = fs.openSync(pipe, fs.constants.O_RDWR | fs.constants.O_NONBLOCK)
        fs.unlinkSync(pipe)
        return end
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    ends.forEach((end) => fs.closeSync(end))
    pipes = []
    if (ctx) await closeApp(ctx)
    ctx = null
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

const helpersOf = (appPid: number): number =>
    execFileSync('ps', ['-Ao', 'ppid=,command='], { encoding: 'utf-8' }).split('\n').filter((line) => line.trim().startsWith(`${appPid} `) && line.includes('folderHelper.js')).length

test('T2081 workspaces that stop opening leave the app its file threads, and their reads end', async () => {
    const repos = Array.from({ length: 8 }, (_, at) => newRepo(path.join(root, `repo-${at}`)))
    ctx = await launchAppWithWorkspaces(repos.map((repo, at) => ({ id: `ws-${at}`, name: `REPO ${at}`, path: repo, sessions: [] })), {
        noTerminals: true,
        settings: { showWorktrees: false, showHomeWorkspace: false },
        env: { CLIMANAGER_TEST_FOLDER_TIMEOUT_MS: String(LATE_MS), CLIMANAGER_TEST_FOLDER_KILL_MS: String(KILL_MS), CLIMANAGER_TEST_FOLDER_RETRY_MS: '60000' }
    })
    const { app, page } = ctx
    await expect(page.locator('[data-workspace-item="ws-7"] .lucide-git-branch + span').first()).toHaveText('main', { timeout: 30_000 })
    await page.waitForTimeout(500)

    const held = repos.slice(0, 6)
    pipes = held.map((repo) => path.join(repo, '.git/config'))
    for (const pipe of pipes) {
        fs.rmSync(pipe)
        execFileSync('mkfifo', [pipe])
    }
    const branches = page.evaluate((folders) => window.api.gitCurrentBranches(folders), repos)
    await page.waitForTimeout(LATE_MS / 2)
    const own = await app.evaluate(async (_electron, file) => {
        const files = process.getBuiltinModule('fs')
        const from = performance.now()
        const read = files.promises.readFile(file, 'utf-8')
        const text = await Promise.race([read, new Promise<string>((resolve) => setTimeout(() => resolve('nothing in 2 seconds'), 2000))])
        return { text, ms: performance.now() - from }
    }, path.join(repos[7], 'a.txt'))
    console.log('[t2081] a file of the app’s own', own)
    expect(own.text).toBe('one\n')
    expect(await branches).toEqual([...held.map(() => undefined), 'main', 'main'])
    const pid = await app.evaluate(() => process.pid)
    expect(helpersOf(pid)).toBeGreaterThanOrEqual(1)
    await expect.poll(() => {
        try {
            fs.closeSync(fs.openSync(pipes[0], fs.constants.O_WRONLY | fs.constants.O_NONBLOCK))
            return 'waited for'
        } catch {
            return 'nobody'
        }
    }, { intervals: [KILL_MS + 1000], timeout: KILL_MS * 3 }).toBe('nobody')

    const logs = path.join(await app.evaluate(({ app: electron }) => electron.getPath('userData')), 'app-log')
    const lines = fs.readdirSync(logs).flatMap((name) => fs.readFileSync(path.join(logs, name), 'utf-8').split('\n')).filter((line) => line.includes('workspace-read-late'))
    expect(JSON.parse(lines[0])).toMatchObject({ kind: 'branch', probing: false, late: 1 })
    expect(lines.join('\n')).not.toContain('repo-')
})
