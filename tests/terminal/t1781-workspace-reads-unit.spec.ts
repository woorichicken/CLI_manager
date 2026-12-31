import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { CurrentBranches } from '../../src/main/currentBranch'
import { branchFromFiles } from '../../src/main/repositoryFiles'
import { WorkspaceReads } from '../../src/main/workspaceReads'
import { git, newRepo, newRoot } from './fixtures/git-shapes'

test('a stalled folder releases readers but never gets a second probe until the first actually ends', async () => {
    const events: boolean[] = []
    const reads = new WorkspaceReads((_, retry) => events.push(retry), 30, 50)
    let finish!: (answer: string) => void
    let calls = 0
    const stalled = () => {
        calls++
        return new Promise<string>(resolve => { finish = resolve })
    }
    const probe = () => reads.read('/slow', 'branch', stalled)
    const a = probe()
    const b = probe()
    const trees = reads.read('/slow/.', 'worktrees', async () => Boolean(await stalled()))
    expect(await reads.read('/fast', 'branch', async () => 'main')).toBe('main')
    expect(await Promise.all([a, b, trees])).toEqual([undefined, undefined, undefined])
    expect(events).toEqual([false])
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(await probe()).toBeUndefined()
    expect(events).toEqual([false])
    expect(calls).toBe(1)
    finish('late')
    await expect.poll(() => events).toEqual([false, true])
    expect(await reads.read('/slow', 'branch', async () => 'fresh')).toBe('late')
    expect(await reads.read('/slow', 'branch', async () => 'fresh')).toBe('fresh')
})

test('a cancelled check cannot restart during the cooldown, even across kinds of read', async () => {
    const events: boolean[] = []
    const reads = new WorkspaceReads((_, retry) => events.push(retry), 30, 200, 45)
    const aborted = await reads.read('/repo', 'worktrees', signal => new Promise<boolean>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason))
    }))
    expect(aborted).toBeUndefined()
    const retry = () => reads.read('/repo', 'branch', async () => 'ready')
    expect(await retry()).toBeUndefined()
    expect(events).toEqual([false])
    await expect.poll(() => events).toEqual([false, true])
    expect(await retry()).toBe('ready')
})

test('unanswered Git probes keep the file pool free and warn only once until recovery', async () => {
    const events: boolean[] = []
    const files: string[] = []
    let available = false
    let probes = 0
    const reads = new WorkspaceReads((folder, retry) => {
        if (folder === '/slow0') events.push(retry)
    }, 30, 30, 60, (folder, signal) => {
        if (folder === '/fast' || available) return Promise.resolve(true)
        probes++
        return new Promise<boolean>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    })
    const read = (folder: string) => Promise.all([
        reads.read(folder, 'home', async () => { files.push(folder); return true }),
        reads.read(folder, 'place', async () => { files.push(folder); return folder }),
        reads.read(folder, 'branch', async () => { files.push(folder); return 'main' })
    ])
    const stalled = Array.from({ length: 6 }, (_, i) => read(`/slow${i}`))
    expect(await read('/fast')).toEqual([true, '/fast', 'main'])
    expect((await Promise.all(stalled)).flat().every(x => x === undefined)).toBe(true)
    expect(probes).toBe(6)
    await expect.poll(() => events).toEqual([false, true])
    await read('/slow0')
    await expect.poll(() => events).toEqual([false, true, true])
    expect(files).toEqual(['/fast', '/fast', '/fast'])
    available = true
    expect(await read('/slow0')).toEqual([true, '/slow0', 'main'])
    const silence = () => reads.read('/slow0', 'worktrees', signal => new Promise<boolean>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason))
    }))
    await silence()
    expect(events).toEqual([false, true, true, false])
    reads.close()
})

test('ordinary branch reads probe each folder once across minutes, but a worktree list needs a recent answer', async () => {
    const root = newRoot()
    const realNow = Date.now
    const probes: string[] = []
    const reads = new WorkspaceReads(() => {}, undefined, undefined, undefined, async folder => {
        probes.push(folder)
        return folder !== root
    })
    const branches = new CurrentBranches({
        reads,
        fromFiles: branchFromFiles,
        askGit: async () => { throw new Error('Unexpected branch query') },
        onError: error => { throw error }
    })
    const list = (folder: string) => reads.read(folder, 'worktrees', async (_, inside) => inside)
    try {
        const a = newRepo(path.join(root, 'first'))
        const b = newRepo(path.join(root, 'second'))
        const folders = [a, b, root]
        let now = realNow()
        Date.now = () => now
        expect(await branches.read(folders)).toEqual(['main', 'main', null])
        expect(await list(a)).toBe(true)
        expect(await list(a)).toBe(false)
        git(b, 'switch', '-qc', 'next')
        for (let round = 0; round < 3; round++) {
            now += 61_000
            expect(await branches.read(folders)).toEqual(['main', 'next', null])
            expect(await reads.read(a, 'home', async () => true)).toBe(true)
            expect(await reads.read(b, 'place', async () => b)).toBe(b)
            expect([...probes].sort()).toEqual([...folders].sort())
        }
        expect(await list(b)).toBe(false)
    } finally {
        Date.now = realNow
        reads.close()
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('only a delayed folder needs a new probe after its late answer is consumed', async () => {
    const probes: string[] = []
    const reads = new WorkspaceReads(() => {}, 30, 30, undefined, async folder => {
        probes.push(folder)
        return true
    })
    const read = (folder: string) => reads.read(folder, 'branch', async () => 'main')
    try {
        await read('/fast')
        await read('/slow')
        let finish!: (answer: string) => void
        const delayed = reads.read('/slow', 'branch', () => new Promise<string>(resolve => { finish = resolve }))
        expect(await delayed).toBeUndefined()
        finish('late')
        await expect.poll(() => read('/slow')).toBe('late')
        expect(probes).toEqual(['/fast', '/slow'])
        expect(await read('/fast')).toBe('main')
        expect(await read('/slow')).toBe('main')
        expect(await read('/slow')).toBe('main')
        expect(probes).toEqual(['/fast', '/slow', '/slow'])
    } finally {
        reads.close()
    }
})

test('a listed worktree skips a folder probe without assuming it is still a repository', async () => {
    const probes: string[] = []
    const reads = new WorkspaceReads(() => {}, undefined, undefined, undefined, async folder => {
        probes.push(folder)
        return true
    })
    try {
        reads.listedWorktree('/tree/.')
        expect(await reads.read('/tree', 'branch', async () => 'topic')).toBe('topic')
        expect(probes).toEqual([])
        expect(await reads.read('/tree', 'worktrees', async (_, inside) => inside)).toBe(false)
    } finally {
        reads.close()
    }
})

test('a transient Home probe failure waits for one retry before accessing files', async () => {
    const events: boolean[] = []
    let launches = 0
    let reads = 0
    const queue = new WorkspaceReads((_, retry) => events.push(retry), 300, 50, 500, async () => {
        if (++launches === 1) throw Object.assign(new Error('try again'), { code: 'EAGAIN' })
        return false
    })
    const check = () => queue.read('/home', 'home', async () => { reads++; return true })
    try {
        expect(await Promise.all([check(), check()])).toEqual([undefined, undefined])
        expect(await check()).toBeUndefined()
        expect([launches, reads]).toEqual([1, 0])
        await expect.poll(() => events).toEqual([false, true])
        expect(await check()).toBe(true)
        expect([launches, reads]).toEqual([2, 1])
    } finally {
        queue.close()
    }
})
