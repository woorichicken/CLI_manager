import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startupPromptAnswer, watchStartupPrompts } from '../../src/renderer/src/utils/startupPrompts'
import { startupRepository } from '../../src/main/workspaceReads'
import { readPrompt } from '../../src/main/promptScreen'

const question = [' Trust this repository?', '', ' /work', '', ' Files here can run code without asking.', '',
    ' ❯ No, exit', '   Yes, I trust this repository', '', ' enter to confirm · esc to cancel']

test('T1956 Claude Code 2.1.358 asks to trust the repository containing the session', () => {
    expect(startupPromptAnswer(question, ['/work'])).toEqual(['\x1b[B', '\r'])
    expect(startupPromptAnswer(question.map(row => row.replace('❯ No', '  No').replace('  Yes', '❯ Yes')), ['/work'])).toEqual(['\r'])
    expect(readPrompt(question, 'claude')?.kind).toBe('trust')
})

test('T1956 a different, partial, home or stale question receives no keys', () => {
    expect(startupPromptAnswer(question)).toBeNull()
    expect(startupPromptAnswer(question, ['/elsewhere'])).toBeNull()
    for (const rows of [
        question.slice(1), question.slice(0, -1), [...question, '❯ draft'], [...question, 'More text'],
        [...question, '❯ No, exit', ' Yes, I trust this repository', question.at(-1)!],
        question.map(row => row.replace('No, exit', 'No, continue without trusting the repository')),
        question.map(row => row.replace('repository?', 'repository and your home folder?')),
        question.map(row => row.replace('this repository', 'this repository and my home folder')),
        ['This is your home folder, so Yes lasts for this session only.', '❯ No, exit', ' Yes, I trust this folder and its repository'],
        ['Trust this repository?', ' /work', '❯ No, exit', ' Yes, I trust this folder'],
    ]) expect(startupPromptAnswer(rows, ['/work']), rows.join('|')).toBeNull()
})

test('T1956 resolve Git from the session directory and exclude home even through links', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'startup-repo-')))
    try {
        const home = join(root, 'home')
        const repo = join(home, 'project')
        const child = join(repo, 'sub')
        mkdirSync(child, { recursive: true })
        mkdirSync(join(home, 'other'))
        for (const dir of [repo, home]) execFileSync('git', ['init', '-q', dir])
        symlinkSync(home, join(root, 'link'))
        expect(await startupRepository(child, home)).toEqual([repo])
        for (const dir of [home, join(root, 'link', 'other'), join(root, 'missing'), root]) {
            expect(await startupRepository(dir, home)).toBeNull()
        }
        expect(await startupRepository(child, join(root, 'missing'))).toBeNull()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test('T1956 a redraw during the repository check cancels the pending answer', async () => {
    let parsed = () => {}
    let rows = question
    const keys: string[] = []
    let checked = false
    const stop = watchStartupPrompts({
        rows: question.length,
        buffer: { active: { baseY: 0, getLine: row => ({ translateToString: () => rows[row] }) } },
        onWriteParsed: callback => { parsed = callback; return { dispose() {} } }
    }, key => keys.push(key), () => true, async () => {
        rows = ['❯ draft']
        parsed()
        checked = true
        return ['/work']
    })
    try {
        parsed()
        await expect.poll(() => checked).toBe(true)
        await new Promise(resolve => setTimeout(resolve, 200))
        expect(keys).toEqual([])
    } finally {
        stop()
    }
})

const captured = (name: string) => readFileSync(join(__dirname, 'fixtures/prompts/claude-2.1.358-' + name + '.txt'), 'utf8').split('\n')

test('T1956 Claude still gets a session-only answer at home', () => {
    expect(startupPromptAnswer(captured('home'))).toEqual(['\x1b[B', '\r'])
})

test('T1956 match the main checkout in all three worktree locations and exclude either home', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'startup-worktree-')))
    try {
        const repo = join(root, 'repo')
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args])
        execFileSync('git', ['init', '-q', repo])
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'seed', '--allow-empty')
        for (const tree of [join(root, 'wt'), join(repo, 'inner'), join(repo, '.claude/worktrees/task')]) {
            git('worktree', 'add', '-q', '--detach', tree)
            const child = join(tree, 'sub')
            mkdirSync(child)
            const dialog = captured('wt').filter(row => !row.includes('Opened from') || tree === join(root, 'wt'))
                .map(row => row.replace('/home/test', root))
            const roots = await startupRepository(child, root)
            expect.soft(startupPromptAnswer(dialog, roots), tree).toEqual(['\x1b[B', '\r'])
            expect.soft(startupPromptAnswer(dialog.map(row => row.replace(repo, tree)), roots)).toEqual(['\x1b[B', '\r'])
            expect.soft(await startupRepository(child, repo)).toBeNull()
            expect.soft(await startupRepository(child, tree)).toBeNull()
        }
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test('T1956 a submodule keeps its own root and a bare repository has none', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'startup-module-')))
    try {
        const repo = join(root, 'repo')
        const child = join(repo, 'module', 'sub')
        const source = join(root, 'source')
        const bare = join(root, 'bare.git')
        for (const dir of [source, repo]) execFileSync('git', ['init', '-q', dir])
        execFileSync('git', ['-C', source, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'seed', '--allow-empty'])
        execFileSync('git', ['-C', repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'module'])
        mkdirSync(child)
        const roots = await startupRepository(child, root)
        const dialog = (path: string) => question.map(row => row.replace('/work', path))
        expect(startupPromptAnswer(dialog(join(repo, 'module')), roots)).toEqual(['\x1b[B', '\r'])
        expect(startupPromptAnswer(dialog(repo), roots)).toBeNull()
        execFileSync('git', ['init', '-q', '--bare', bare])
        expect(await startupRepository(bare, root)).toBeNull()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test('T1956 leave home folder trust to the user', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'startup-home-')))
    try {
        const repo = join(root, 'proj')
        const tree = join(root, 'task')
        const seed = join(root, 'seed')
        execFileSync('git', ['init', '-q', seed])
        execFileSync('git', ['-C', seed, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'seed', '--allow-empty'])
        execFileSync('git', ['clone', '-q', '--bare', seed, join(repo, '.git')])
        execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '--detach', tree])
        const other = join(root, 'task-user')
        mkdirSync(other)
        expect(await startupRepository(tree, other)).toEqual([tree, repo])
        for (const home of [join(tree, 'home'), join(repo, 'home')]) {
            mkdirSync(home)
            expect.soft(await startupRepository(tree, home)).toBeNull()
        }
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})
