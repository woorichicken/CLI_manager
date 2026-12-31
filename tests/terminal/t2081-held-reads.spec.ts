import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { HELD, holdInHelpers } from './fixtures/held-in-app'
import { newRepo, newRoot } from './fixtures/git-shapes'

/**
 * T2081 in the app — a session's folder holds a command file, a folder and a new file that do not open: the window still
 * gets its answers from main while the `/` menu, a search by name and the Diff window's list wait for them.
 */

const QUICK_MS = 1000

let root = ''
let ctx: LaunchResult | null = null
let pipes: string[] = []

const letGo = (): void => {
    for (const pipe of pipes.splice(0)) {
        const end = fs.openSync(pipe, fs.constants.O_RDWR | fs.constants.O_NONBLOCK)
        fs.unlinkSync(pipe)
        fs.closeSync(end)
    }
}
test.beforeEach(() => { root = newRoot() })
test.afterEach(async () => {
    letGo()
    if (ctx) await closeApp(ctx)
    ctx = null
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

const helpers = (): Array<{ pid: number; parent: number }> => execFileSync('ps', ['-Ao', 'pid=,ppid=,command='], { encoding: 'utf-8' }).split('\n')
    .filter((line) => line.includes('folderHelper.js')).map((line) => line.trim().split(/\s+/).map(Number)).map(([pid, parent]) => ({ pid, parent }))
async function helpersOf(app: LaunchResult['app']): Promise<number[]> {
    const parent = await app.evaluate(() => process.pid)
    return helpers().filter((helper) => helper.parent === parent).map(({ pid }) => pid)
}

const openApp = async (repo: string): Promise<LaunchResult> => {
    fs.mkdirSync(path.join(root, 'claude'))
    return launchAppWithWorkspaces([{ id: 'ws', name: 'T2081', path: repo, sessions: [{ id: 's-t2081', name: 'One', cliToolName: 'claude' }] }], {
        noTerminals: true, settings: { showHomeWorkspace: false }, env: { HOME: root, CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CLIMANAGER_HOME: path.join(root, 'manager') }
    })
}

type Ask = 'commands' | 'search' | 'diff'

for (const [what, ask, answer] of [
    ['the `/` menu', 'commands', (value: any) => expect(value.map((command: any) => command.source)).toEqual(expect.arrayContaining(['notice', 'builtin']))],
    ['a search by name', 'search', (value: any) => expect(value).toMatchObject({ success: false, files: [] })],
    ['the list of changes', 'diff', (value: any) => expect(value.data.files.map((file: any) => [file.path, file.additions])).toEqual([['fine.txt', 3], ['new.held', 0]])]
] as Array<[string, Ask, (value: unknown) => void]>) {
    test(`T2081 while ${what} waits for what does not open, main answers the window`, async () => {
        test.setTimeout(90_000)
        const repo = newRepo(path.join(root, 'repo'))
        fs.writeFileSync(path.join(repo, 'fine.txt'), 'one\ntwo\n')
        ctx = await openApp(repo)
        const { app, page } = ctx
        const place: Record<Ask, string> = { commands: path.join(repo, '.claude/commands/slow.held.md'), search: path.join(repo, 'slow.held/door'), diff: path.join(root, 'elsewhere') }
        const pipe = place[ask]
        fs.mkdirSync(path.dirname(pipe), { recursive: true })
        execFileSync('mkfifo', [pipe])
        pipes.push(pipe)
        if (ask === 'diff') fs.symlinkSync(pipe, path.join(repo, 'new.held'))
        await holdInHelpers(app)
        // a helper from before that holds nothing: the next ask starts another
        for (const pid of await helpersOf(app)) process.kill(pid, 'SIGKILL')
        await app.evaluate((_electron, held) => { process.getBuiltinModule('module').createRequire(held)(held) }, HELD)

        const asking = page.evaluate(([kind, folder]) => {
            if (kind === 'commands') return window.api.listChatCommands('s-t2081') as Promise<unknown>
            return kind === 'search' ? window.api.searchFiles(folder, 'zzz') : window.api.getDiffSummary('ws', 'head')
        }, [ask, repo])
        asking.catch(() => undefined)
        await page.waitForTimeout(1000)
        const from = Date.now()
        const main = page.evaluate(() => window.api.getSettings()).then(() => Date.now() - from, () => Infinity)
        const waited = await Promise.race([main, new Promise<number>((resolve) => setTimeout(() => resolve(Infinity), 3000))])
        console.log(`[t2081] ${ask}: main answered after ${waited} ms`)
        expect(waited).toBeLessThan(QUICK_MS)
        if (ask === 'search') {
            const newer = await page.evaluate((folder) => window.api.searchFiles(`${folder}/.git`, 'HEAD'), repo)
            expect(newer.files.map((file) => file.name)).toContain('HEAD')
        }
        answer(await asking)
    })
}

test('T2081 the app quits while the `/` menu waits for what does not open: no helper stays', async () => {
    const repo = newRepo(path.join(root, 'repo'))
    ctx = await openApp(repo)
    const { app, page } = ctx
    const pipe = path.join(repo, '.claude/commands/slow.held.md')
    fs.mkdirSync(path.dirname(pipe), { recursive: true })
    execFileSync('mkfifo', [pipe])
    pipes.push(pipe)
    await holdInHelpers(app)
    for (const pid of await helpersOf(app)) process.kill(pid, 'SIGKILL')
    page.evaluate(() => window.api.listChatCommands('s-t2081')).catch(() => undefined)
    await page.waitForTimeout(1000)
    const held = await helpersOf(app)
    expect(held).toHaveLength(1)

    const gone = new Promise((resolve) => app.process().once('exit', resolve))
    await app.evaluate(({ app: electron }) => { setTimeout(() => electron.quit(), 0) })
    await gone
    try {
        await expect.poll(() => helpers().filter(({ pid }) => held.includes(pid)), { timeout: 4000 }).toEqual([])
    } finally {
        for (const { pid } of helpers()) if (held.includes(pid)) process.kill(pid, 'SIGKILL')
    }
})
