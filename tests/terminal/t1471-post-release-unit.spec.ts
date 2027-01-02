import { test, expect } from '@playwright/test'
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT } from './helpers'

/**
 * T1471 — scripts/post-release.cjs says DONE only when the site and the changelog really changed.
 *
 * Nothing here reaches outside: the script is copied into a temporary folder (it finds its files from its own place),
 * HOME is temporary, and PATH holds only stand-ins — curl and psql print canned answers, the upload is an empty script,
 * and git works on a local website repository whose origin is a bare one beside it. The checkout is one several people
 * use: `during` lets someone else do something in it, or at the origin, at a moment of the run.
 */

const OLD = '1.0.0'
const NEW = '1.0.1'
const DMG = 'not a real disk image'
const LINK_SUBJECT = `chore: v${NEW} 다운로드 링크 갱신`
const DATABASE_HOST = 'database.invalid'
const SITE_FILES = ['app/page.tsx', 'components/site-header.tsx', 'components/cta-section.tsx']
const REAL_GIT = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim()

interface World {
    root: string
    site: string
    origin: string
    flag(name: string): string
    set(name: string): void
    unset(name: string): void
    /** Git in the website repository, as a person would type it. */
    git(...args: string[]): string
    /** Shell lines run once while the files go up, or after the last check and before the push. */
    during(moment: 'upload' | 'push', script: string): void
    run(...more: string[]): { code: number | null; output: string }
}

const GIT_ENV = {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com'
}

function command(file: string, body: string): void {
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
}

function makeWorld(root: string): World {
    const bin = path.join(root, 'bin')
    const home = path.join(root, 'home')
    const site = path.join(home, 'Downloads', 'solhun-web-page')
    const origin = path.join(root, 'site-origin.git')
    const flag = (name: string): string => path.join(root, `flag-${name}`)
    const upload = path.join(root, '.claude', 'skills', 'upload-to-r2', 'scripts')
    for (const dir of [bin, site, upload, path.join(root, 'scripts'), path.join(root, 'release')]) fs.mkdirSync(dir, { recursive: true })

    for (const file of ['post-release.cjs', 'github-release.cjs']) {
        fs.copyFileSync(path.join(REPO_ROOT, 'scripts', file), path.join(root, 'scripts', file))
    }
    fs.writeFileSync(path.join(upload, 'upload-to-r2.js'), [
        `require('fs').writeFileSync(${JSON.stringify(flag('uploaded'))}, '')`,
        `if (require('fs').existsSync(${JSON.stringify(flag('during-upload'))})) require('child_process').execFileSync('/bin/sh', [${JSON.stringify(flag('during-upload'))}])`
    ].join('\n'))
    for (const arch of ['arm64', 'x64']) fs.writeFileSync(path.join(root, 'release', `cli-manager-${NEW}-${arch}.dmg`), DMG)
    fs.writeFileSync(path.join(root, 'notes.json'), JSON.stringify({ title: 'Title', description: 'Words', improvements: [], fixes: [] }))

    command(path.join(bin, 'node'), `exec "${process.execPath}" "$@"`)
    command(path.join(bin, 'gh'), `echo '{"tag_name":"v${NEW}","draft":false,"prerelease":false}'`)
    command(path.join(bin, 'grep'), 'exec /usr/bin/grep "$@"')
    command(path.join(bin, 'curl'), `case "$*" in *http_code*) printf '200 0';; *) printf 'HTTP/2 200\\r\\ncontent-length: ${DMG.length}\\r\\n';; esac`)
    command(path.join(bin, 'git'), `if [ "$1" = push ] && [ -e "${flag('during-push')}" ]; then /bin/mv "${flag('during-push')}" "${flag('during-push')}-over"; /bin/sh "${flag('during-push')}-over" >/dev/null; fi\nif [ "$1" = push ] && [ -e "${flag('push-fails')}" ]; then echo 'fatal: unable to access: timed out' >&2; exit 128; fi\nif [ "$1" = push ] && [ -e "${flag('push-does-nothing')}" ]; then exit 0; fi\nif [ "$1" = fetch ] && [ -e "${flag('fetch-fails')}" ]; then echo 'fatal: unable to access: timed out' >&2; exit 128; fi\nexec "${REAL_GIT}" "$@"`)
    command(path.join(bin, 'psql'), [
        `case " $* " in *' -X '*) ;; *) if [ -e "${flag('psqlrc')}" ]; then echo 'Timing is on.'; fi;; esac`,
        'case "$*" in',
        "  *'select 1'*) echo 1; exit 0;;",
        `  *'count(*)'*) if [ -e "${flag('count-fails')}" ]; then echo "psql: error: connection to server at $1 failed" >&2; exit 2; fi; echo 0; exit 0;;`,
        `  *'select version'*) if [ -e "${flag('readback-fails')}" ]; then echo "psql: error: connection to server at $1 failed" >&2; exit 2; fi; echo 'v${NEW}|today|Title'; exit 0;;`,
        'esac',
        `/bin/cat > "${flag('inserted')}"`
    ].join('\n'))

    const git = (cwd: string, ...args: string[]): string =>
        execFileSync(REAL_GIT, args, { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home, ...GIT_ENV }, stdio: 'pipe' })
    git(root, 'init', '-q', '--bare', '-b', 'main', origin)
    git(site, 'init', '-q', '-b', 'main')
    for (const file of SITE_FILES) {
        fs.mkdirSync(path.dirname(path.join(site, file)), { recursive: true })
        fs.writeFileSync(path.join(site, file), `https://downloads.example/cli-manager-${OLD}-arm64.dmg\n`)
    }
    git(site, 'add', ...SITE_FILES)
    git(site, 'commit', '-q', '-m', 'site')
    git(site, 'remote', 'add', 'origin', origin)
    git(site, 'push', '-q', '-u', 'origin', 'main')

    return {
        root,
        site,
        origin,
        flag,
        set: (name) => fs.writeFileSync(flag(name), ''),
        unset: (name) => fs.renameSync(flag(name), `${flag(name)}-over`),
        git: (...args) => git(site, ...args),
        during: (moment, script) => fs.writeFileSync(flag(`during-${moment}`), [
            'set -e',
            'PATH=/usr/bin:/bin',
            `git() { "${REAL_GIT}" "$@"; }`,
            `cd "${site}"`,
            script
        ].join('\n')),
        run(...more) {
            const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'post-release.cjs'), '--version', NEW, '--notes', path.join(root, 'notes.json'), ...more], {
                cwd: root,
                encoding: 'utf8',
                env: {
                    PATH: bin,
                    HOME: home,
                    ...GIT_ENV,
                    DATABASE_URL: `postgres://${DATABASE_HOST}/none`,
                    R2_ACCOUNT_ID: 'x',
                    R2_ACCESS_KEY_ID: 'x',
                    R2_SECRET_ACCESS_KEY: 'x',
                    R2_BUCKET_NAME: 'x'
                }
            })
            return { code: result.status, output: `${result.stdout}${result.stderr}` }
        }
    }
}

const published = (world: World): string =>
    execFileSync(REAL_GIT, ['--git-dir', world.origin, 'show', `main:${SITE_FILES[0]}`], { encoding: 'utf8' })

const publishedSubjects = (world: World): string[] =>
    execFileSync(REAL_GIT, ['--git-dir', world.origin, 'log', '--format=%s', 'main'], { encoding: 'utf8' }).trim().split('\n')

/** A release whose link commit was made and whose push failed; the network is back afterwards. */
function releaseWhosePushFailed(world: World): void {
    world.set('push-fails')
    expect(world.run().code).toBe(1)
    expect(published(world)).toContain(OLD)
    world.unset('push-fails')
}

/** The website as it was, a reason given, and no command that would take the rest out with it. */
function expectNothingPublished(world: World, result: { code: number | null; output: string }, reason: string, atOrigin = ['site']): void {
    expect(result.output).toContain(reason)
    expect(result.output).not.toMatch(/git (-C \S+ )?push/)
    expect(result.output).not.toContain('DONE')
    expect(result.code).toBe(1)
    expect(publishedSubjects(world)).toEqual(atOrigin)
}

const ANOTHER_MAC_PUSHES = "git clone -q ../../../site-origin.git ../other; cd ../other; echo words > other.txt; git add other.txt; git commit -q -m 'from another Mac'; git push -q origin main"

function someoneCommits(world: World): void {
    fs.writeFileSync(path.join(world.site, 'half-done.txt'), 'words\n')
    world.git('add', 'half-done.txt')
    world.git('commit', '-q', '-m', 'half-done page')
}

test.describe('T1471 post-release reports what happened', () => {
    let world: World

    test.beforeEach(() => {
        world = makeWorld(fs.mkdtempSync(path.join(os.tmpdir(), 't1471-')))
    })

    test.afterEach(() => {
        fs.rmSync(world.root, { recursive: true, force: true })
    })

    test('with everything answering, the site and the changelog change', () => {
        const { code, output } = world.run()
        expect(output).toContain('DONE')
        expect(code).toBe(0)
        expect(published(world)).toContain(NEW)
        expect(fs.existsSync(world.flag('inserted'))).toBe(true)
    })

    test('the run after a failed push publishes the link commit that was left', () => {
        releaseWhosePushFailed(world)

        const { code, output } = world.run()
        expect(output).toContain('DONE')
        expect(code).toBe(0)
        expect(published(world)).toContain(NEW)
        expect(publishedSubjects(world)).toEqual([LINK_SUBJECT, 'site'])
    })

    test('a run when everything is already up passes and pushes nothing', () => {
        expect(world.run().code).toBe(0)
        expect(world.run().code).toBe(0)
        expect(publishedSubjects(world)).toEqual([LINK_SUBJECT, 'site'])
    })

    test('--check tells of the link commit that was left and does not push it', () => {
        releaseWhosePushFailed(world)

        const { code, output } = world.run('--check')
        expect(output).toContain(LINK_SUBJECT)
        expect(code).toBe(0)
        expect(publishedSubjects(world)).toEqual(['site'])
    })

    test.describe('what is ahead before the run', () => {
        test('a commit of someone else stops it before anything goes up', () => {
            someoneCommits(world)
            expectNothingPublished(world, world.run(), 'half-done page')
            expect(fs.existsSync(world.flag('uploaded'))).toBe(false)
        })

        test('one beside the link commit keeps both here', () => {
            releaseWhosePushFailed(world)
            world.unset('uploaded')
            someoneCommits(world)
            expectNothingPublished(world, world.run(), 'half-done page')
            expect(fs.existsSync(world.flag('uploaded'))).toBe(false)
        })

        test('two link commits are one too many', () => {
            releaseWhosePushFailed(world)
            world.unset('uploaded')
            world.git('commit', '-q', '--allow-empty', '-m', LINK_SUBJECT)
            expectNothingPublished(world, world.run(), LINK_SUBJECT)
            expect(fs.existsSync(world.flag('uploaded'))).toBe(false)
        })
    })

    test.describe('what is in the link commit', () => {
        test('another file', () => {
            releaseWhosePushFailed(world)
            fs.writeFileSync(path.join(world.site, 'half-done.txt'), 'words\n')
            world.git('add', 'half-done.txt')
            world.git('commit', '-q', '--amend', '--no-edit')
            expectNothingPublished(world, world.run(), 'half-done.txt')
        })

        test('more than the version in a file that carries a link: named, and the commit left as it is', () => {
            releaseWhosePushFailed(world)
            fs.appendFileSync(path.join(world.site, SITE_FILES[1]), 'half-done header\n')
            world.git('commit', '-q', '-a', '--amend', '--no-edit')
            const before = world.git('rev-parse', 'HEAD')

            expectNothingPublished(world, world.run(), SITE_FILES[1])
            expect(world.git('rev-parse', 'HEAD')).toBe(before)
        })
    })

    test.describe('what someone does while the files go up', () => {
        test('an edit in a file that carries a link stays theirs, and nothing is written over it', () => {
            world.during('upload', `echo 'half-done header' >> ${SITE_FILES[1]}`)
            expectNothingPublished(world, world.run(), SITE_FILES[1])
            expect(fs.readFileSync(path.join(world.site, SITE_FILES[1]), 'utf8')).toContain('half-done header')
            expect(fs.readFileSync(path.join(world.site, SITE_FILES[0]), 'utf8')).toContain(OLD)
        })

        test('a commit on main, and a move to a branch without it', () => {
            world.during('upload', "echo words > half-done.txt; git add half-done.txt; git commit -q -m 'half-done page'; git checkout -q -b another origin/main")
            expectNothingPublished(world, world.run(), 'another')
        })

        test('a commit at the origin stops it before a link is written, so that a pull is all that is needed', () => {
            world.during('upload', ANOTHER_MAC_PUSHES)
            expectNothingPublished(world, world.run(), 'website behind origin/main', ['from another Mac', 'site'])
            expect(world.git('log', '--format=%s').trim()).toBe('site')
            expect(world.git('status', '--porcelain')).toBe('')
        })
    })

    test.describe('what changes between the last check and the push', () => {
        test('a commit on main, and a move to another branch: only the commit that was checked goes out', () => {
            world.during('push', "echo words > half-done.txt; git add half-done.txt; git commit -q -m 'half-done page'; git checkout -q -b another origin/main")
            world.run()
            expect(publishedSubjects(world)).toEqual([LINK_SUBJECT, 'site'])
        })

        test('a commit at the origin is not pushed over', () => {
            world.during('push', ANOTHER_MAC_PUSHES)
            expectNothingPublished(world, world.run(), 'push failed', ['from another Mac', 'site'])
        })
    })

    test('a website origin that cannot be fetched stops the run before anything goes up', () => {
        world.set('fetch-fails')
        expectNothingPublished(world, world.run(), 'could not fetch website origin')
        expect(fs.existsSync(world.flag('uploaded'))).toBe(false)
    })

    test('a push that reports success without arriving is not DONE', () => {
        world.set('push-does-nothing')
        expectNothingPublished(world, world.run(), 'origin/main does not have the link commit')
    })

    test('a database that does not answer is not «entry already exists»', () => {
        world.set('count-fails')
        const { code, output } = world.run()
        expect(output).not.toContain('changelog entry already exists')
        expect(output).not.toContain(DATABASE_HOST)
        expect(code).toBe(1)
    })

    test('an entry that cannot be read back is not reported as read back', () => {
        world.set('readback-fails')
        const { code, output } = world.run()
        expect(output).not.toContain('PASS  changelog inserted')
        expect(output).not.toContain(DATABASE_HOST)
        expect(code).toBe(1)
    })

    test('what a person\'s psqlrc prints is not read as an answer', () => {
        world.set('psqlrc')
        expect(world.run().code).toBe(0)
        expect(fs.existsSync(world.flag('inserted'))).toBe(true)
    })
})
