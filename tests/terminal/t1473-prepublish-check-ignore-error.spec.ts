import { test, expect } from '@playwright/test'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT } from './helpers'

/**
 * T1473 — the pre-publish gate does not pass a check it could not run.
 *
 * `git check-ignore` exits 1 when nothing matched and 128 when it failed. Both read as «nothing is ignored». Git is a
 * stand-in that lists one file and answers check-ignore with the exit code under test.
 */

const NOTHING_MATCHED = 1
const GIT_FAILED = 128

function runGate(checkIgnoreExit: number): { code: number | null; output: string } {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 't1473-'))
    try {
        const bin = path.join(repo, 'bin')
        fs.mkdirSync(path.join(repo, 'scripts'))
        fs.mkdirSync(bin)
        const script = path.join(repo, 'scripts', 'prepublish-check.cjs')
        fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'prepublish-check.cjs'), script)
        fs.writeFileSync(
            path.join(bin, 'git'),
            `#!/bin/sh\ncase "$1" in\n  ls-files) printf 'readme.txt\\0';;\n  check-ignore) /bin/cat >/dev/null; echo 'fatal: stand-in' >&2; exit ${checkIgnoreExit};;\nesac\n`,
            { mode: 0o755 }
        )
        const result = spawnSync(process.execPath, [script, '--only=ignored-but-tracked'], { cwd: repo, encoding: 'utf8', env: { PATH: bin } })
        return { code: result.status, output: `${result.stdout}${result.stderr}` }
    } finally {
        fs.rmSync(repo, { recursive: true, force: true })
    }
}

test.describe('T1473 ignored-but-tracked', () => {
    test('nothing matched is a pass', () => {
        expect(runGate(NOTHING_MATCHED).code).toBe(0)
    })

    test('git failing is not a pass', () => {
        expect(runGate(GIT_FAILED).code).toBe(1)
    })
})
