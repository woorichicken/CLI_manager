import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { REPO_ROOT } from './helpers'

/**
 * T432 — prepublish-check unpushed release commit gate.
 *
 * `docs(release-todos): …` is not a release commit and must pass, while a
 * versioned release commit (`chore: v1.39.0 릴리즈`, `release v1.39.0`,
 * `릴리즈 1.39.0`) must still fail when unpushed. A topic branch whose upstream
 * is the remote default branch (`origin/main`) skips the unpushed check.
 */

const SCRIPT = path.join(REPO_ROOT, 'scripts', 'prepublish-check.cjs')

interface Result {
    code: number
    output: string
}

function runGit(cwd: string, args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: 'pipe' })
}

function runChecker(repo: string, args: string[] = []): Result {
    const copied = path.join(repo, 'scripts', 'prepublish-check.cjs')
    try {
        const output = execFileSync('node', [copied, ...args], { cwd: repo, encoding: 'utf-8', stdio: 'pipe' })
        return { code: 0, output }
    } catch (error: any) {
        return { code: error.status ?? 1, output: `${error.stdout ?? ''}${error.stderr ?? ''}` }
    }
}

function makeTrackedRepo(): { root: string; repo: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-prepub-t432-'))
    const remote = path.join(root, 'origin.git')
    const repo = path.join(root, 'work')

    runGit(root, ['init', '-q', '--bare', '-b', 'main', remote])
    runGit(root, ['clone', '-q', remote, repo])
    runGit(repo, ['config', 'user.email', 'test@example.com'])
    runGit(repo, ['config', 'user.name', 'Test'])

    fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true })
    fs.copyFileSync(SCRIPT, path.join(repo, 'scripts', 'prepublish-check.cjs'))
    fs.writeFileSync(path.join(repo, 'README.md'), 'init\n')
    runGit(repo, ['add', '-A'])
    runGit(repo, ['commit', '-q', '-m', 'chore: init'])
    runGit(repo, ['push', '-q', '-u', 'origin', 'main'])
    return { root, repo }
}

function commitChange(repo: string, file: string, content: string, message: string): void {
    fs.writeFileSync(path.join(repo, file), content)
    runGit(repo, ['add', file])
    runGit(repo, ['commit', '-q', '-m', message])
}

test.describe('T432 prepublish-check unpushed release detection', () => {
    test('docs(release-todos) commit passes while versioned release commits fail on main', () => {
        const { root, repo } = makeTrackedRepo()
        try {
            commitChange(repo, 'docs.md', 'a\n', 'docs(release-todos): skill commands wait for 1.49.0')
            const docRes = runChecker(repo, ['--only=unpushed'])
            expect(docRes.code, docRes.output).toBe(0)
            expect(docRes.output).toContain('PASS')

            commitChange(repo, 'docs.md', 'b\n', 'fix: going back to a release without daemon')
            const proseRes = runChecker(repo, ['--only=unpushed'])
            expect(proseRes.code, proseRes.output).toBe(0)
            expect(proseRes.output).toContain('PASS')

            commitChange(repo, 'docs.md', 'c\n', 'chore: v1.39.0 릴리즈')
            const relRes = runChecker(repo, ['--only=unpushed'])
            expect(relRes.code, relRes.output).toBe(1)
            expect(relRes.output).toContain('FAIL')
            expect(relRes.output).toContain('chore: v1.39.0 릴리즈')
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })

    test('other versioned release subject formats still fail when unpushed', () => {
        for (const subject of ['release v1.39.0', '릴리즈 1.39.0', 'chore: v1.39.0']) {
            const { root, repo } = makeTrackedRepo()
            try {
                commitChange(repo, 'bump.txt', subject + '\n', subject)
                const res = runChecker(repo, ['--only=unpushed'])
                expect(res.code, `${subject}\n${res.output}`).toBe(1)
                expect(res.output).toContain('FAIL')
            } finally {
                fs.rmSync(root, { recursive: true, force: true })
            }
        }
    })

    test('topic branch tracking default branch skips the unpushed check', () => {
        const { root, repo } = makeTrackedRepo()
        try {
            runGit(repo, ['switch', '-q', '-c', 'feat/work-branch', '--track', 'origin/main'])
            commitChange(repo, 'docs.md', 'a\n', 'docs(release-todos): notes')
            commitChange(repo, 'bump.txt', 'b\n', 'chore: v1.39.0 릴리즈')

            const skipped = runChecker(repo, ['--only=unpushed'])
            expect(skipped.code, skipped.output).toBe(0)
            expect(skipped.output).toContain('PASS')
            expect(skipped.output).not.toContain('[unpushed]')

            // Once the topic branch tracks its own remote branch, the check runs again.
            runGit(repo, ['push', '-q', '-u', 'origin', 'feat/work-branch'])
            commitChange(repo, 'bump.txt', 'c\n', 'chore: v1.40.0 릴리즈')
            const ownUpstream = runChecker(repo, ['--only=unpushed'])
            expect(ownUpstream.code, ownUpstream.output).toBe(1)
            expect(ownUpstream.output).toContain('chore: v1.40.0 릴리즈')
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })
})
