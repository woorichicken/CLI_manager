import { test, expect } from '@playwright/test'
import { execFileSync, spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { appLog } from '../../src/main/appLog'
import { CurrentBranches } from '../../src/main/currentBranch'
import { WorkspaceReads } from '../../src/main/workspaceReads'
import { buildFolderHelper } from './fixtures/folder-helper'
import { git, newRepo } from './fixtures/git-shapes'

/**
 * T2081 — a workspace folder whose files do not open keeps nothing of the app's: its file threads stay free, the other
 * folders are named, and what was judged late ends. A pipe stands in for a file macOS holds behind a permission window.
 */

/** Neither is there in code from before them. */
function newer<T>(file: string): T | null {
    try {
        return require(file) as T
    } catch {
        return null
    }
}
const FolderReads = newer<typeof import('../../src/main/FolderReads')>('../../src/main/FolderReads')?.FolderReads
const branchFromFiles = newer<typeof import('../../src/main/repositoryFiles')>('../../src/main/repositoryFiles')?.branchFromFiles

const LATE_MS = 400
const KILL_MS = 2000
const RETRY_MS = 300
const QUICK_MS = 300

let built: string
let entry: string
let root: string
const pipes: string[] = []
const closing: Array<() => void> = []

test.beforeAll(async () => {
    built = fs.mkdtempSync(path.join(os.tmpdir(), 't2081-helper-'))
    entry = await buildFolderHelper(built)
})
test.afterAll(() => fs.rmSync(built, { recursive: true, force: true }))
test.beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2081-')))
})
test.afterEach(async () => {
    for (const close of closing.splice(0)) close()
    // whoever still waits on a pipe, this process included, is let go; who comes for it later finds none
    const ends = pipes.splice(0).map((pipe) => {
        const end = fs.openSync(pipe, fs.constants.O_RDWR | fs.constants.O_NONBLOCK)
        fs.unlinkSync(pipe)
        return end
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    ends.forEach((end) => fs.closeSync(end))
    fs.rmSync(root, { recursive: true, force: true })
})

const repo = (name: string): string => newRepo(path.join(root, name))

function holdConfig(folder: string): string {
    const config = path.join(folder, '.git/config')
    fs.renameSync(config, `${config}.kept`)
    execFileSync('mkfifo', [config])
    pipes.push(config)
    return config
}

const letGo = (config: string): void => {
    pipes.splice(pipes.indexOf(config), 1)
    fs.renameSync(`${config}.kept`, config)
}

/** Whether some process sits in open() of the pipe: only then does a writer that does not wait get in. */
function isWaitedFor(pipe: string): boolean {
    try {
        fs.closeSync(fs.openSync(pipe, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK))
        return true
    } catch {
        return false
    }
}

function branchesOf(options: { killMs?: number; askGit?: (folder: string) => Promise<string | null> } = {}) {
    const folders = FolderReads ? new FolderReads({ entry, lateMs: LATE_MS }) : null
    const told: Array<{ folder: string; retry: boolean }> = []
    const asked: string[] = []
    const reads = new WorkspaceReads((folder, retry) => told.push({ folder, retry }), LATE_MS, RETRY_MS, options.killMs ?? KILL_MS)
    closing.push(() => reads.close())
    const branches = new CurrentBranches({
        reads,
        fromFiles: (folder, signal) => folders!.branch(folder, signal),
        askGit: async (folder) => {
            asked.push(folder)
            return options.askGit ? options.askGit(folder) : null
        },
        onError: () => undefined
    })
    return { branches, folders, told, asked, reads }
}

const took = async <T>(work: Promise<T>): Promise<{ ms: number; value: T }> => {
    const from = performance.now()
    const value = await work
    return { ms: performance.now() - from, value }
}
const soon = <T>(work: Promise<T>): Promise<T | 'nothing yet'> => Promise.race([work, new Promise<'nothing yet'>((resolve) => setTimeout(() => resolve('nothing yet'), 1500))])

test('T2081 folders that do not open take none of the app\'s file threads, the others are named, and the late reads end', async () => {
    const held = Array.from({ length: 6 }, (_, at) => repo(`held-${at}`))
    const fine = Array.from({ length: 6 }, (_, at) => repo(`fine-${at}`))
    const { branches, folders, told } = branchesOf()
    const configs = held.map(holdConfig)

    const reading = branches.read([...held, ...fine], false)
    await new Promise((resolve) => setTimeout(resolve, LATE_MS / 2))
    const own = await took(soon(fs.promises.readFile(path.join(fine[0], 'a.txt'), 'utf-8')))
    expect(own.value, 'a file the app reads for itself').toBe('one\n')
    expect(own.ms).toBeLessThan(QUICK_MS)

    expect(await reading).toEqual([...held.map(() => undefined), ...fine.map(() => 'main')])
    expect(told).toEqual(held.map((folder) => ({ folder, retry: false })))
    expect((await took(branches.read(fine, false))).value, 'and again').toEqual(fine.map(() => 'main'))

    await expect.poll(() => folders!.helpers, { timeout: KILL_MS + 3000 }).toBe(1)
    await expect.poll(() => told.filter(({ retry }) => retry).length, { timeout: 5000 }).toBe(held.length)
    expect(fs.existsSync(configs[0])).toBe(true)
})

test('T2081 a folder that opens after its read has ended is named at the next look; one that opens in time is named late', async () => {
    const [gone, slow] = [repo('gone'), repo('slow')]
    const { branches, folders, told } = branchesOf()
    const [goneConfig, slowConfig] = [gone, slow].map(holdConfig)
    expect(await branches.read([gone, slow], false)).toEqual([undefined, undefined])

    const writer = spawn('/bin/sh', ['-c', 'exec cat "$1" > "$2"', 'sh', `${slowConfig}.kept`, slowConfig])
    await expect.poll(() => told.some(({ folder, retry }) => folder === slow && retry), { timeout: 1000 }).toBe(true)
    writer.kill()
    expect(await branches.read([slow], false), 'the answer that came late').toEqual(['main'])

    await expect.poll(() => folders!.helpers, { timeout: KILL_MS + 3000 }).toBe(0)
    expect(isWaitedFor(goneConfig), 'nobody waits for it any more').toBe(false)
    letGo(goneConfig)
    await expect.poll(async () => (await branches.read([gone], false))[0], { timeout: 3000 }).toBe('main')
})

test('T2081 more held folders than the helpers take: four helpers, and the rest is asked of git', async () => {
    const held = Array.from({ length: 40 }, (_, at) => {
        const folder = path.join(root, `held-${at}`)
        fs.cpSync(at === 0 ? repo('seed') : path.join(root, 'seed'), folder, { recursive: true })
        holdConfig(folder)
        return folder
    })
    const fine = repo('fine')
    const { branches, folders, asked } = branchesOf({ killMs: 30_000, askGit: async (folder) => (folder === fine ? 'main' : new Promise<never>(() => undefined)) })
    const answers = branches.read([...held, fine], false)
    let most = 0
    const looking = setInterval(() => (most = Math.max(most, folders?.helpers ?? 0)), 20)
    expect(await answers).toEqual([...held.map(() => undefined), 'main'])
    clearInterval(looking)
    expect(most).toBe(4)
    expect(asked).toContain(fine)
    expect(await soon(fs.promises.readFile(path.join(fine, 'a.txt'), 'utf-8'))).toBe('one\n')
})

test('T2081 a helper that dies, or cannot start, leaves the name to git', async () => {
    const [held, fine] = [repo('held'), repo('fine')]
    holdConfig(held)
    const { branches, folders, asked } = branchesOf({ askGit: async () => 'from git' })
    const reading = branches.read([held], false)
    await new Promise((resolve) => setTimeout(resolve, LATE_MS / 2))
    execFileSync('pkill', ['-KILL', '-f', entry])
    expect(await reading).toEqual(['from git'])
    expect(await branches.read([fine], false), 'the next one starts another').toEqual(['main'])
    expect(folders!.helpers).toBe(1)

    const broken = new FolderReads!({ entry: path.join(root, 'none.js') })
    const without = new CurrentBranches({ fromFiles: (folder, signal) => broken.branch(folder, signal), askGit: async () => 'from git', onError: () => undefined })
    expect(await without.read([fine], false)).toEqual(['from git'])
    expect(asked).toEqual([held])
})

test('T2081 the helper ends with the app that started it, also while a file is held', async () => {
    const held = repo('held')
    const config = holdConfig(held)
    const app = spawn(process.execPath, ['-e', `
        const helper = require('child_process').spawn(process.execPath, [${JSON.stringify(entry)}], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' })
        helper.send({ id: 1, name: 'branch', input: { folder: ${JSON.stringify(held)} } }, () => process.stdout.write(String(helper.pid)))
    `], { stdio: ['ignore', 'pipe', 'ignore'] })
    closing.push(() => app.kill('SIGKILL'))
    const pid = Number(await new Promise<string>((resolve) => app.stdout.once('data', (data) => resolve(String(data)))))
    const isAlive = (): boolean => {
        try {
            return process.kill(pid, 0)
        } catch {
            return false
        }
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(isAlive()).toBe(true)
    app.kill('SIGKILL')
    await expect.poll(isAlive, { timeout: 3000 }).toBe(false)
    await expect.poll(() => isWaitedFor(config), { timeout: 3000 }).toBe(false)
})

test('T2081 in the helper every shape of folder reads as it does in the app', async () => {
    const plain = repo('plain')
    fs.mkdirSync(path.join(plain, 'sub/deep'), { recursive: true })
    git(plain, 'worktree', 'add', '-q', '-b', 'feat/x', path.join(root, 'tree'))
    git(plain, 'worktree', 'add', '-q', '-b', 'pruned', path.join(root, 'pruned'))
    fs.rmSync(path.join(plain, '.git/worktrees/pruned'), { recursive: true })
    fs.symlinkSync(path.join(plain, 'sub'), path.join(root, 'link'))
    const outer = repo('outer')
    git(outer, 'submodule', '--quiet', 'add', plain, 'module')
    const detached = repo('detached')
    git(detached, 'checkout', '-q', '--detach')
    const korean = repo('한글 폴더')
    git(korean, 'checkout', '-q', '-b', '기능/한글')
    fs.mkdirSync(path.join(root, 'no-repo'))
    const locked = repo('locked')
    const folders = [plain, path.join(plain, 'sub/deep'), ...['tree', 'pruned', 'link', 'no-repo', 'gone', 'plain/a.txt', 'plain/a.txt/under'].map((name) => path.join(root, name)),
        path.join(outer, 'module'), detached, korean, locked, path.join(plain, '.git'), '/', '', path.relative(process.cwd(), plain)]
    const inHelper = new FolderReads!({ entry })
    const told = (work: Promise<unknown>): Promise<unknown> => work.catch((error: NodeJS.ErrnoException) => error.code)
    fs.chmodSync(path.join(locked, '.git'), 0)
    try {
        const here = await Promise.all(folders.map((folder) => told(branchFromFiles!(folder))))
        const there = await Promise.all(folders.map((folder) => told(inHelper.branch(folder))))
        expect(there).toEqual(here)
        expect(here.slice(0, 3)).toEqual([{ branch: 'main' }, { branch: 'main' }, { branch: 'feat/x' }])
        expect(here[folders.indexOf(locked)]).toBe('EACCES')
    } finally {
        fs.chmodSync(path.join(locked, '.git'), 0o755)
    }
})

test('T2081 the app log says what was late and how many, and names no folder', async () => {
    const folder = path.join(root, 'app-log')
    appLog.start({ dir: folder, enabled: true, freeBytes: () => 1e12 })
    try {
        const held = [repo('secret-one'), repo('secret-two')]
        held.forEach(holdConfig)
        const { branches } = branchesOf()
        await branches.read(held, false)
        const reads = new WorkspaceReads(() => undefined, 50, 50, 100, () => new Promise(() => undefined))
        closing.push(() => reads.close())
        await reads.read('/secret-three', 'place', async () => '')
        const failing = new WorkspaceReads(() => undefined, 50, 50, 100, () => Promise.reject(new Error('git did not start')))
        closing.push(() => failing.close())
        await failing.read('/home', 'home', async () => true)
        appLog.flush()
        const text = fs.readdirSync(folder).map((name) => fs.readFileSync(path.join(folder, name), 'utf-8')).join('')
        const lines = text.trim().split('\n').map((line) => JSON.parse(line)).filter(({ event }) => event === 'workspace-read-late')
        expect(lines[0]).toMatchObject({ kind: 'branch', probing: false, late: 1 })
        expect(lines.at(-1)).toMatchObject({ kind: 'branch', probing: false, late: 2, again: 1 })
        expect(lines).toContainEqual(expect.objectContaining({ kind: 'place', probing: true, late: 1 }))
        expect(lines.filter(({ kind }) => kind === 'home'), 'a check that failed at once was not late').toEqual([])
        expect(text).not.toMatch(/secret|t2081/)
    } finally {
        appLog.setEnabled(false)
    }
})
