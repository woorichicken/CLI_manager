import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, saveMetrics, type LaunchResult, type SeedWorkspace } from './helpers'
import { git, newRepo, newRoot } from './fixtures/git-shapes'

/**
 * T1558 — how often the running app starts git for the sidebar's branch names, and what still asks git: the «Switch
 * Branch» menu when it opens, and Pull from main when it is pressed. Counted by a `git` that stands first in PATH and
 * writes each start down before it runs the real one.
 */

const REPOSITORIES = 20
const GONE_FOLDERS = 10
const LIST_CHANGES = 20
const COUNTED = ['git-list-branches', 'git-current-branches']

let root: string
let ctx: LaunchResult | undefined

test.beforeEach(() => { root = newRoot() })
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

/** `/usr/local/bin` keeps the app from replacing PATH with the login shell's. */
function countingGit(): { env: Record<string, string>; starts: () => string[] } {
    const bin = path.join(root, 'bin')
    const log = path.join(root, 'git-starts')
    const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim()
    fs.mkdirSync(bin)
    fs.writeFileSync(log, '')
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfolder="$PWD"\nif [ "$1" = "-C" ]; then folder="$2"; fi\necho "$folder" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 })
    return {
        env: { PATH: `${bin}:${process.env.PATH}:/usr/local/bin` },
        starts: () => fs.readFileSync(log, 'utf-8').split('\n').filter(Boolean)
    }
}

async function countAsks(app: LaunchResult['app']): Promise<() => Promise<Record<string, number>>> {
    await app.evaluate(({ ipcMain }, channels) => {
        const counts: Record<string, number> = Object.fromEntries(channels.map((channel) => [channel, 0]))
        Object.assign(globalThis, { __branchAsks: counts })
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        for (const channel of channels) {
            const handler = handlers.get(channel)
            if (handler) handlers.set(channel, (...args: unknown[]) => {
                counts[channel]++
                return handler(...args)
            })
        }
    }, COUNTED)
    return () => app.evaluate(() => ({ ...(globalThis as unknown as { __branchAsks: Record<string, number> }).__branchAsks }))
}

/** What any change of a session does in the window: the workspace list is a new one. */
const changeList = (app: LaunchResult['app'], workspaceId: string, session: { id: string; name: string; cwd: string }): Promise<void> =>
    app.evaluate(({ BrowserWindow }, [workspace, changed]) => {
        BrowserWindow.getAllWindows()[0].webContents.send('control-api-session', { type: 'updated', workspaceId: workspace, session: { ...(changed as object), type: 'regular' } })
    }, [workspaceId, session] as const)

/** Every dialog is answered with its second button (OK); gives what they said. */
async function answerDialogs(app: LaunchResult['app']): Promise<() => Promise<string[]>> {
    await app.evaluate(({ dialog }) => {
        const asked: string[] = []
        Object.assign(globalThis, { __asked: asked })
        dialog.showMessageBox = (async (options: { message: string }) => {
            asked.push(options.message)
            return { response: 1, checkboxChecked: false }
        }) as never
    })
    return () => app.evaluate(() => (globalThis as unknown as { __asked: string[] }).__asked)
}

const branchUnder = (page: Page, workspaceId: string) => page.locator(`[data-workspace-item="${workspaceId}"] .lucide-git-branch + span`).first()

async function checkBranchReads(showWorktrees: boolean): Promise<void> {
    const { env, starts } = countingGit()
    const home = path.join(root, 'manager')
    const bot = path.join(home, 'bots', 'keeper')
    fs.mkdirSync(bot, { recursive: true })
    fs.writeFileSync(path.join(bot, 'SOUL.md'), 'Keeper\n')
    const workspaces: SeedWorkspace[] = [
        ...Array.from({ length: REPOSITORIES }, (_, i) => ({ id: `repo-${i}`, name: `REPO ${i}`, path: newRepo(path.join(root, `repo-${i}`)), sessions: [] })),
        ...Array.from({ length: GONE_FOLDERS }, (_, i) => ({ id: `gone-${i}`, name: `GONE ${i}`, path: path.join(root, `gone-${i}`), sessions: [] }))
    ]
    const session = { id: 's-0', name: 'SHELL', cwd: workspaces[0].path! }
    workspaces[0].sessions = [session]
    ctx = await launchAppWithWorkspaces(workspaces, { env: { ...env, HOME: root, CLIMANAGER_HOME: home }, settings: { showWorktrees, showHomeWorkspace: false } })
    const { app, page } = ctx
    expect(await app.evaluate(() => process.env.PATH?.split(':')[0])).toBe(path.join(root, 'bin'))
    let errorLines = 0
    app.process().stderr!.on('data', (chunk) => { errorLines += String(chunk).split(/Git (?:list|current) branch(?:es)? error/).length - 1 })
    await expect(branchUnder(page, `repo-${REPOSITORIES - 1}`)).toHaveText('main', { timeout: 30_000 })
    const repos = workspaces.slice(0, REPOSITORIES).map(w => w.path!)
    const gone = new Set(workspaces.slice(REPOSITORIES).map(w => w.path!))
    const expected = showWorktrees ? repos.flatMap(folder => [folder, folder]) : []
    const fromRepos = () => starts().filter(folder => !gone.has(folder))
    if (showWorktrees) await expect.poll(() => fromRepos().length, { timeout: 30_000 }).toBeGreaterThanOrEqual(expected.length)
    await page.waitForTimeout(2000)

    const asks = await countAsks(app)
    const [startup, errorsBefore] = [starts(), errorLines]
    const missing = startup.filter(folder => gone.has(folder))
    await app.evaluate(() => {
        const now = Date.now
        Date.now = () => now() + 61_000
    })
    git(repos[3], 'checkout', '-q', '-b', 'switched')
    await changeList(app, 'repo-0', { ...session, name: 'SHELL 0' })
    await expect(branchUnder(page, 'repo-3')).toHaveText('switched', { timeout: 30_000 })
    const afterMinute = starts().length - startup.length
    git(repos[3], 'checkout', '-q', '-b', 'latest')
    for (let i = 1; i < LIST_CHANGES; i++) {
        await changeList(app, 'repo-0', { ...session, name: `SHELL ${i}` })
        await page.waitForTimeout(50)
    }
    await expect(branchUnder(page, 'repo-3')).toHaveText('latest', { timeout: 30_000 })
    let last = -1
    await expect.poll(() => {
        const [now, before] = [starts().length, last]
        last = now
        return now === before
    }, { intervals: [1500], timeout: 50_000 }).toBe(true)

    const counted: Record<string, number> = {
        startupGitStarts: startup.length, missingFolderStarts: missing.length, afterMinute,
        gitStarts: starts().length - startup.length, ...(await asks()), errorLines: errorLines - errorsBefore
    }
    saveMetrics(showWorktrees ? 't1558-branch-asks' : 't1558-branch-asks-hidden', counted)
    expect(startup.filter(folder => !gone.has(folder)).sort()).toEqual(expected.sort())
    // A negative folder probe cannot stand in for the worktree list's own Git check.
    for (const folder of gone) {
        expect(missing.filter(path => path === folder).length).toBeLessThanOrEqual(showWorktrees ? 2 : 0)
    }
    expect(afterMinute).toBe(0)
    await expect(page.locator('[data-workspace-item="gone-0"] .lucide-git-branch')).toHaveCount(0)
    expect(counted.gitStarts).toBe(0)
    expect(counted['git-list-branches']).toBe(0)
    expect(counted['git-current-branches']).toBeGreaterThan(0)
    expect(counted['git-current-branches']).toBeLessThanOrEqual(LIST_CHANGES)
    expect(counted.errorLines).toBe(0)
}

for (const showWorktrees of [false, true]) {
    test(`twenty changes of the list start no git, and the names follow after a minute (worktrees ${showWorktrees ? 'shown' : 'hidden'})`,
        () => checkBranchReads(showWorktrees))
}

test('the branch menu lists what is there now, keeps a worktree branch from being picked, and a checkout shows', async () => {
    const repo = newRepo(path.join(root, 'repo'))
    git(repo, 'worktree', 'add', '-q', '-b', 'in-worktree', path.join(root, 'worktree'))
    ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'MENU', path: repo, sessions: [{ id: 's-menu', name: 'SHELL' }] }], { settings: { showWorktrees: false } })
    const { page } = ctx
    const branch = branchUnder(page, 'ws')
    await expect(branch).toHaveText('main')
    git(repo, 'branch', 'made-later')

    await branch.click()
    const menu = page.locator('[data-sidebar-menu="branch"]')
    await expect(menu.getByRole('button', { name: 'made-later' })).toBeEnabled()
    await expect(menu.getByRole('button', { name: 'main' })).toBeDisabled()
    await expect(menu.getByRole('button', { name: /^in-worktree/ })).toBeDisabled()
    await expect(menu.getByRole('button', { name: /^in-worktree/ })).toContainText('(worktree)')

    git(repo, 'branch', 'later-still')
    await menu.getByTitle('Refresh branches').click()
    await expect(menu.getByRole('button', { name: 'later-still' })).toBeEnabled()

    await menu.getByRole('button', { name: 'made-later' }).click()
    await expect(menu).toHaveCount(0)
    await expect(branch).toHaveText('made-later')
    expect(git(repo, 'branch', '--show-current')).toBe('made-later')

    await branch.click()
    await expect(menu.getByRole('button', { name: 'made-later' })).toBeDisabled()
    await expect(menu.getByRole('button', { name: 'main' })).toBeEnabled()
})

test('Pull from main takes the branch the parent is on when it is pressed', async () => {
    const parent = newRepo(path.join(root, 'parent'))
    const worktree = path.join(root, 'worktree')
    git(parent, 'worktree', 'add', '-q', '-b', 'task', worktree)
    ctx = await launchAppWithWorkspaces([
        { id: 'parent', name: 'PARENT', path: parent, sessions: [{ id: 's-parent', name: 'SHELL' }] },
        { id: 'task', name: 'TASK', path: worktree, parentWorkspaceId: 'parent', branchName: 'task', sessions: [] }
    ])
    const { app, page } = ctx
    await expect(branchUnder(page, 'parent')).toHaveText('main')
    const asked = await answerDialogs(app)
    // a terminal switches the parent; nothing in the workspace list changes
    git(parent, 'checkout', '-q', '-b', 'release')
    fs.writeFileSync(path.join(parent, 'release.txt'), 'only on release\n')
    git(parent, 'add', '.')
    git(parent, 'commit', '-q', '-m', 'release work')

    await page.getByText('TASK', { exact: true }).click({ button: 'right' })
    await page.getByRole('button', { name: 'Pull from main' }).click()
    await expect.poll(async () => (await asked()).length).toBe(2)
    expect((await asked())[0]).toBe('Pull changes from "release" into "task"?')
    expect(fs.existsSync(path.join(worktree, 'release.txt'))).toBe(true)
})

test('Pull from main does not take a fetched commit for the one its parent is on, and stops when git cannot say', async () => {
    const parent = newRepo(path.join(root, 'parent'))
    const worktree = path.join(root, 'worktree')
    git(parent, 'worktree', 'add', '-q', '-b', 'task', worktree)
    git(parent, 'checkout', '-q', '-b', 'fetched')
    fs.writeFileSync(path.join(parent, 'fetched.txt'), 'the parent does not have this\n')
    git(parent, 'add', '.')
    git(parent, 'commit', '-q', '-m', 'fetched')
    git(parent, 'update-ref', 'refs/remotes/origin/main', 'main')
    git(parent, 'checkout', '-q', 'origin/main')
    ctx = await launchAppWithWorkspaces([
        { id: 'parent', name: 'PARENT', path: parent, sessions: [{ id: 's-parent', name: 'SHELL' }] },
        { id: 'task', name: 'TASK', path: worktree, parentWorkspaceId: 'parent', branchName: 'task', sessions: [] }
    ])
    const { app, page } = ctx
    await expect(branchUnder(page, 'parent')).toHaveText('origin/main')
    const asked = await answerDialogs(app)
    const pull = async (): Promise<void> => {
        await page.getByText('TASK', { exact: true }).click({ button: 'right' })
        await page.getByRole('button', { name: 'Pull from main' }).click()
    }

    // what a fetch does to the ref the parent is detached at
    git(parent, 'update-ref', 'refs/remotes/origin/main', 'fetched')
    await pull()
    await expect.poll(async () => (await asked()).length).toBe(2)
    expect((await asked())[0]).toBe(`Pull changes from "${git(parent, 'rev-parse', '--short', 'HEAD')}" into "task"?`)
    expect(fs.existsSync(path.join(worktree, 'fetched.txt'))).toBe(false)

    fs.appendFileSync(path.join(parent, '.git', 'config'), '[core\n')
    await pull()
    await expect.poll(async () => (await asked()).length).toBe(3)
    expect((await asked())[2]).toBe('Could not read which branch "PARENT" is on. Nothing was merged.')
})
