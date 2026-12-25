import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { simpleGit } from 'simple-git'
import { CurrentBranches } from '../../src/main/currentBranch'
import { git, makeShapes, newRepo, newRoot } from './fixtures/git-shapes'

/**
 * T1556 — the branch under a workspace is read from the repository's files. Every shape of folder shows the name the
 * app showed when it asked git each time (`askGit` below is that question), and git is not started for an ordinary one.
 */

const askGit = async (folder: string): Promise<string | null> => {
    const repo = simpleGit(folder)
    return (await repo.checkIsRepo()) ? (await repo.branch()).current : null
}

let root: string
let asked: string[]
let errors: unknown[]
let clock: number
let branches: CurrentBranches

test.beforeEach(() => {
    root = newRoot()
    asked = []
    errors = []
    clock = 0
    branches = new CurrentBranches({
        askGit: (folder) => {
            asked.push(folder)
            return askGit(folder)
        },
        onError: (error) => errors.push(error),
        now: () => clock
    })
})
test.afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const read = async (folder: string): Promise<string | null> => (await branches.read([folder]))[0]

test('every shape of folder keeps its name, and only the unusual ones cost a question to git', async () => {
    const { ordinary, onlyGitKnows } = makeShapes(root)
    const shapes = { ...ordinary, ...onlyGitKnows }
    const names = Object.keys(shapes)
    const expected = await Promise.all(names.map((name) => askGit(shapes[name])))
    const byName = (values: (string | null)[]): Record<string, string | null> => Object.fromEntries(names.map((name, i) => [name, values[i]]))

    expect(byName(await branches.read(Object.values(shapes)))).toEqual(byName(expected))
    expect(asked.sort()).toEqual(Object.values(onlyGitKnows).sort())

    expect(byName(await branches.read(Object.values(shapes)))).toEqual(byName(expected))
    expect(asked, 'nothing changed, so git is not asked again').toHaveLength(Object.keys(onlyGitKnows).length)
    expect(errors).toEqual([])
})

test('a switch made in a terminal shows at the next read', async () => {
    const repo = newRepo(path.join(root, 'repo'))
    expect(await read(repo)).toBe('main')
    git(repo, 'checkout', '-q', '-b', 'next')
    expect(await read(repo)).toBe('next')
    expect(asked).toEqual([])

    git(repo, 'tag', 'v1')
    git(repo, 'checkout', '-q', 'v1')
    expect(await read(repo)).toBe('v1')
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'two')
    git(repo, 'checkout', '-q', '--detach')
    expect(await read(repo)).toBe(await askGit(repo))
    git(repo, 'tag', '-d', 'v1')
    expect(await read(repo)).toBe(await askGit(repo))
    git(repo, 'checkout', '-q', 'main')
    expect(await read(repo)).toBe('main')
})

test('a first commit, a new repository and a folder that comes back show', async () => {
    const folder = path.join(root, 'late')
    expect(await read(folder)).toBeNull()
    fs.mkdirSync(folder)
    expect(await read(folder)).toBeNull()
    git(folder, 'init', '-q', '-b', 'main')
    expect(await read(folder)).toBe('')
    git(folder, 'commit', '-q', '--allow-empty', '-m', 'one')
    expect(await read(folder)).toBe('main')
    expect(asked).toEqual([])
})

test('a folder that is gone says nothing', async () => {
    const file = path.join(root, 'file')
    fs.writeFileSync(file, '')
    expect(await branches.read([path.join(root, 'gone'), path.join(file, 'under a file')])).toEqual([null, null])
    expect(asked).toEqual([])
    expect(errors).toEqual([])
})

test('a repository git cannot read is still an error, once a minute at most', async () => {
    const repo = newRepo(path.join(root, 'broken'))
    fs.appendFileSync(path.join(repo, '.git', 'config'), '[core\n')
    for (let i = 0; i < 5; i++) expect(await read(repo)).toBeNull()
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain('bad config')
    clock += 61_000
    expect(await read(repo)).toBeNull()
    expect(errors).toHaveLength(2)
})

test("another user's repository is git's to judge", async () => {
    const repo = newRepo(path.join(root, 'theirs'))
    const getuid = process.getuid!
    process.getuid = () => getuid() + 1
    try {
        expect(await read(repo)).toBe('main')
    } finally {
        process.getuid = getuid
    }
    expect(asked).toEqual([repo])
})
