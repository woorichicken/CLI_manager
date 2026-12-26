import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const IDENTITY = ['-c', 'user.name=T1556', '-c', 'user.email=t1556@example.com', '-c', 'protocol.file.allow=always']

export const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', [...IDENTITY, ...args], { cwd, encoding: 'utf-8', stdio: 'pipe' }).trim()

/** For a git command that stops half way on purpose (a rebase that conflicts). */
export function gitStops(cwd: string, ...args: string[]): void {
    try {
        git(cwd, ...args)
    } catch {
        return
    }
    throw new Error(`git ${args.join(' ')} did not stop`)
}

export function newRepo(dir: string, ...initArgs: string[]): string {
    git(path.dirname(dir), 'init', '-q', '-b', 'main', ...initArgs, dir)
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'one')
    return dir
}

export const newRoot = (): string => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-branches-')))

function gitHasReftable(root: string): boolean {
    try {
        git(root, 'init', '-q', '--ref-format=reftable', path.join(root, 'probe'))
        return true
    } catch {
        return false
    }
}

/** A folder of every shape a workspace can have. `ordinary` ones are named without a git process. */
export function makeShapes(root: string): { ordinary: Record<string, string>; onlyGitKnows: Record<string, string> } {
    const at = (...names: string[]): string => path.join(root, ...names)
    const plain = newRepo(at('plain'))
    fs.mkdirSync(at('plain', 'sub', 'deep'), { recursive: true })
    const parent = newRepo(at('parent'))
    git(parent, 'worktree', 'add', '-q', '-b', 'feat/x', at('worktree'))
    fs.mkdirSync(at('worktree', 'in'))
    git(parent, 'worktree', 'add', '-q', '-b', 'gone', at('pruned'))
    fs.rmSync(at('parent', '.git', 'worktrees', 'pruned'), { recursive: true })
    const korean = newRepo(at('korean'))
    git(korean, 'checkout', '-q', '-b', '기능/한글')
    const packed = newRepo(at('packed'))
    git(packed, 'checkout', '-q', '-b', 'release/1.0')
    git(packed, 'pack-refs', '--all')
    git(root, 'init', '-q', '-b', 'trunk', at('unborn'))
    const orphan = newRepo(at('orphan'))
    git(orphan, 'symbolic-ref', 'HEAD', 'refs/heads/not-yet')
    git(root, 'init', '-q', '-b', 'main', '--separate-git-dir', at('separate-git'), at('separate'))
    git(at('separate'), 'commit', '-q', '--allow-empty', '-m', 'one')
    git(root, 'clone', '-q', '--bare', plain, at('bare.git'))
    fs.mkdirSync(at('hub'))
    git(root, 'clone', '-q', '--bare', plain, at('hub', '.bare'))
    fs.writeFileSync(at('hub', '.git'), 'gitdir: ./.bare\n')
    git(at('hub'), 'worktree', 'add', '-q', '-b', 'hub-branch', at('hub', 'work'))
    fs.symlinkSync(at('plain', 'sub'), at('link'))
    fs.mkdirSync(at('no-repo'))

    const detached = newRepo(at('detached'))
    git(detached, 'checkout', '-q', '--detach')
    const onTag = newRepo(at('on-tag'))
    git(onTag, 'tag', 'v1')
    git(onTag, 'checkout', '-q', 'v1')
    const moved = newRepo(at('moved'))
    git(moved, 'checkout', '-q', '--detach')
    git(moved, 'commit', '-q', '--allow-empty', '-m', 'two')
    const rebasing = newRepo(at('rebasing'))
    git(rebasing, 'checkout', '-q', '-b', 'side')
    fs.writeFileSync(path.join(rebasing, 'a.txt'), 'side\n')
    git(rebasing, 'commit', '-q', '-am', 'side')
    git(rebasing, 'checkout', '-q', 'main')
    fs.writeFileSync(path.join(rebasing, 'a.txt'), 'main\n')
    git(rebasing, 'commit', '-q', '-am', 'main')
    git(rebasing, 'checkout', '-q', 'side')
    gitStops(rebasing, 'rebase', 'main')
    const superproject = newRepo(at('super'))
    git(superproject, 'submodule', 'add', '-q', plain, 'mod')
    fs.mkdirSync(at('plain', 'empty', '.git'), { recursive: true })
    const elsewhere = newRepo(at('elsewhere'))
    git(elsewhere, 'config', 'core.worktree', at('no-repo'))

    const onlyGitKnows: Record<string, string> = {
        'detached at a commit': detached,
        'detached at a tag': onTag,
        'detached, then a commit': moved,
        'a rebase that stopped': rebasing,
        'a submodule': at('super', 'mod'),
        'an empty .git inside a repository': at('plain', 'empty'),
        'core.worktree elsewhere': elsewhere,
        'the folder over a bare repository': at('hub')
    }
    if (gitHasReftable(root)) {
        onlyGitKnows['reftable'] = newRepo(at('reftable'), '--ref-format=reftable')
        git(at('reftable'), 'checkout', '-q', '-b', 'on-reftable')
    }
    return {
        ordinary: {
            'a repository': plain,
            'a folder in a repository': at('plain', 'sub', 'deep'),
            'a repository with worktrees': parent,
            'a worktree': at('worktree'),
            'a folder in a worktree': at('worktree', 'in'),
            'a worktree git has forgotten': at('pruned'),
            'a Korean name': korean,
            'packed refs': packed,
            'no commit yet': at('unborn'),
            'a branch with no commit yet': orphan,
            'a separate git dir': at('separate'),
            'a bare repository': at('bare.git'),
            'a worktree of a bare repository': at('hub', 'work'),
            'inside .git': at('plain', '.git', 'refs'),
            'through a symlink': at('link'),
            'no repository': at('no-repo')
        },
        onlyGitKnows
    }
}
