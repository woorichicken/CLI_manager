#!/usr/bin/env node
/**
 * Post-release distribution: R2 upload, website links, changelog.
 *
 * These three steps ran by hand until now, in an order that matters and with
 * failure modes that are invisible from the outside. The website can advertise
 * a download URL that 404s, and nobody finds out until a user clicks it.
 *
 * So each step verifies the thing it just changed, from the outside:
 *   - after uploading, the public R2 URL must actually serve the file
 *   - the website links are only rewritten once those URLs are live
 *   - after committing, no stale version string may remain in the site
 *   - after inserting, the changelog row must be readable back
 *
 * Usage:
 *   DATABASE_URL=... node scripts/post-release.cjs --version 1.7.0 --check
 *   DATABASE_URL=... node scripts/post-release.cjs --version 1.7.0 --notes notes.json
 *   node scripts/post-release.cjs --version 1.7.0 --skip-changelog
 *
 * `--notes` is a JSON file: { title, description, improvements[], fixes[] }.
 * DATABASE_URL is read from the environment on purpose — a connection string in
 * this repository would be a committed credential.
 */

const { spawnSync } = require('child_process')
const { existsSync, readFileSync, writeFileSync, statSync } = require('fs')
const { join } = require('path')
const { readRelease } = require('./github-release.cjs')

const ROOT = join(__dirname, '..')
const RELEASE_DIR = join(ROOT, 'release')
const SITE_DIR = join(process.env.HOME, 'Downloads', 'solhun-web-page')
const R2_PUBLIC_BASE = 'https://pub-dc249db286af4c1991fedf690157891d.r2.dev'
const UPLOAD_SCRIPT = join(ROOT, '.claude', 'skills', 'upload-to-r2', 'scripts', 'upload-to-r2.js')

/** Gitignored credential file: distribution secrets live here, never in the repo. */
const ENV_FILE = join(ROOT, '.env.release')

/**
 * Loads `.env.release` into the environment if present.
 *
 * The upload script reads its credentials from the environment so the code can
 * be shared publicly. Keeping the values in one gitignored file means the
 * maintainer never has to export anything by hand, and a fresh clone simply
 * gets a script that asks for credentials it does not have — which is the
 * correct behaviour for someone else's bucket.
 */
function loadReleaseEnv() {
    if (!existsSync(ENV_FILE)) return false
    for (const line of readFileSync(ENV_FILE, 'utf-8').split('\n')) {
        const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/.exec(line)
        if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
    }
    return true
}

/** Files on the site that carry download URLs. Verified, not assumed. */
const SITE_LINK_FILES = ['app/page.tsx', 'components/site-header.tsx', 'components/cta-section.tsx']

let failed = false

const log = (m) => console.log(m)
const pass = (n, d) => log(`  PASS  ${n}${d ? ` — ${d}` : ''}`)
const warn = (n, d) => log(`  WARN  ${n}${d ? ` — ${d}` : ''}`)
const section = (t) => log(`\n${t}`)

function fail(name, detail, fix) {
    failed = true
    log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
    if (fix) log(`        → ${fix}`)
}

/** `out` is stdout+stderr: many CLIs report on stderr even when they succeed. An answer to read is in `stdout`. */
function run(cmd, args, options = {}) {
    const r = spawnSync(cmd, args, { encoding: 'utf-8', ...options })
    return { ok: r.status === 0 && !r.error, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, stdout: r.stdout ?? '', status: r.status }
}

const siteGit = (...args) => run('git', args, { cwd: SITE_DIR })
const linesOf = (text) => text.split('\n').filter(Boolean)

/** Without the person's psqlrc: what it switches on (timing) is printed into the answers. */
const psql = (args, options) => run('psql', [process.env.DATABASE_URL, '-X', ...args], options)

const PSQL_NO_CONNECTION = 2

/** Why psql failed, without the database's address: its connection errors name the host, the user, even the whole URL. */
function psqlFailure({ status, out }) {
    if (status === null) return 'psql did not run'
    if (status === PSQL_NO_CONNECTION) return 'no connection to the database'
    return linesOf(out.split(process.env.DATABASE_URL).join('<DATABASE_URL>')).slice(-2).join(' ')
}

const dmgNames = (version) => [`cli-manager-${version}-arm64.dmg`, `cli-manager-${version}-x64.dmg`]

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

/**
 * A link commit made on a stale main is rejected at push — after R2 was uploaded
 * and the site files were rewritten (v1.11.0: 14 commits behind, `COMPLETED WITH
 * FAILURES`). The stale-link check would also read an old tree. Only fetches.
 */
function checkWebsiteUpToDate() {
    const fetched = run('git', ['fetch', '-q', 'origin', 'main'], { cwd: SITE_DIR })
    if (!fetched.ok) {
        fail('could not fetch website origin', fetched.out.split('\n')[0], 'without it nobody knows what the site has; run this again')
        return
    }
    const behind = run('git', ['rev-list', '--count', 'HEAD..origin/main'], { cwd: SITE_DIR }).out.trim()
    if (behind === '0') pass('website up to date with origin/main')
    else fail('website behind origin/main', `${behind} commit(s)`, `git -C ${SITE_DIR} pull --ff-only origin main`)
}

const linkedVersion = (text) => /cli-manager-(\d+\.\d+\.\d+)-/.exec(text)?.[1] ?? null
const withLinksTo = (text, from, to) => text.split(`cli-manager-${from}-`).join(`cli-manager-${to}-`)
const linkCommitSubject = (version) => `chore: v${version} 다운로드 링크 갱신`

/**
 * What keeps a commit from being the link commit this script makes for `version`, or null. Its text is compared, not
 * only its subject and files: this checkout is shared, and an edit someone was making can end up in the same files.
 */
function whyNotLinkCommit(sha, version) {
    const subject = siteGit('log', '-1', '--format=%s', sha)
    if (!subject.ok || subject.stdout.trim() !== linkCommitSubject(version)) return 'not the link commit of this version'

    const changed = siteGit('diff', '--no-renames', '--name-only', `${sha}^`, sha)
    const files = linesOf(changed.stdout)
    if (!changed.ok || files.length === 0) return 'its changes could not be read'
    const others = files.filter((file) => !SITE_LINK_FILES.includes(file))
    if (others.length > 0) return `it also changes ${others.join(', ')}`

    const textAt = (rev, file) => siteGit('cat-file', 'blob', `${rev}:${file}`)
    const from = linkedVersion(textAt(`${sha}^`, SITE_LINK_FILES[0]).stdout)
    const mixed = files.filter((file) => {
        const before = textAt(`${sha}^`, file)
        const after = textAt(sha, file)
        return !from || !before.ok || !after.ok || after.stdout !== withLinksTo(before.stdout, from, version)
    })
    return mixed.length > 0 ? `more than the version changed in ${mixed.join(', ')}` : null
}

/**
 * The commit this run may push: HEAD, when it is the one commit ahead of origin/main and is this version's link commit.
 * `{ sha: null }` when nothing is ahead. Anything else is told and left as it is, for a person: null.
 */
function readWaitingLinkCommit(version) {
    const head = siteGit('rev-parse', 'HEAD')
    const sha = head.stdout.trim()
    const ahead = siteGit('log', '--format=%h %s', `origin/main..${sha}`)
    if (!head.ok || !ahead.ok) {
        fail('could not compare the website with origin/main', (head.ok ? ahead : head).out.split('\n')[0])
        return null
    }
    const commits = linesOf(ahead.stdout)
    if (commits.length === 0) return { sha: null }

    const why = commits.length > 1 ? 'more than one' : whyNotLinkCommit(sha, version)
    if (!why) return { sha, line: commits[0] }
    fail('website has commits this script does not publish', `${commits.join(' | ')} — ${why}`, 'nothing was published or undone; a person looks at them and decides')
    return null
}

const websiteBranch = () => siteGit('rev-parse', '--abbrev-ref', 'HEAD').out.trim()

/**
 * On main, clean, and nothing ahead of origin/main but this version's link commit. Asked before the upload and again
 * before the files are written: the upload takes minutes, and other sessions work in this checkout.
 */
function checkWebsiteIsUntouched(version) {
    const dirty = linesOf(siteGit('status', '--porcelain').out).filter((l) => !l.startsWith('??'))
    if (dirty.length === 0) pass('website repo clean')
    else fail('website repo has uncommitted changes', dirty.join(', '), 'an edit someone is making, or links an earlier run wrote and did not commit; a person finishes them or puts them back')

    const branch = websiteBranch()
    if (branch === 'main') pass('website on main')
    else fail('website not on main', branch)

    const waiting = readWaitingLinkCommit(version)
    if (waiting?.sha) warn('website link commit not published yet', `${waiting.line} — the release run publishes it`)
}

function preflight(version, { skipChangelog }) {
    section('Preflight')

    if (!/^\d+\.\d+\.\d+$/.test(version)) {
        fail('malformed version', version)
        return
    }

    for (const name of dmgNames(version)) {
        const path = join(RELEASE_DIR, name)
        if (existsSync(path)) pass(name, `${(statSync(path).size / 1024 / 1024).toFixed(0)}MB`)
        else fail(`missing ${name}`, '', 'run scripts/release.cjs --build first')
    }

    if (existsSync(UPLOAD_SCRIPT)) pass('upload script present')
    else fail('upload script missing', UPLOAD_SCRIPT)

    const missingR2 = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME']
        .filter((name) => !process.env[name])
    if (missingR2.length === 0) pass('R2 credentials loaded', existsSync(ENV_FILE) ? '.env.release' : 'environment')
    else fail('R2 credentials missing', missingR2.join(', '), `set them in ${ENV_FILE} or the environment`)

    if (existsSync(SITE_DIR)) {
        checkWebsiteUpToDate()
        checkWebsiteIsUntouched(version)
    } else {
        fail('website repo not found', SITE_DIR)
    }

    if (skipChangelog) {
        warn('changelog skipped')
        return
    }

    if (!process.env.DATABASE_URL) {
        fail('DATABASE_URL not set', '', 'export it, or pass --skip-changelog')
        return
    }
    const db = psql(['-t', '-A', '-c', 'select 1'])
    if (db.ok) pass('changelog database reachable')
    else fail('cannot reach changelog database', psqlFailure(db))
}

// ---------------------------------------------------------------------------
// Step 1 — R2
// ---------------------------------------------------------------------------

function uploadToR2(version) {
    section('R2 upload')

    const result = run('node', [UPLOAD_SCRIPT, version], { cwd: ROOT, stdio: 'pipe' })
    if (!result.ok) {
        fail('upload failed', result.out.split('\n').slice(-3).join(' ').trim())
        return
    }
    pass('uploaded', dmgNames(version).join(', '))
}

/**
 * Asks the public CDN whether the files are really there.
 *
 * A successful upload API call is not the same fact as a working download URL,
 * and the website is about to point users at these exact addresses.
 */
function verifyR2(version) {
    section('R2 verification')

    for (const name of dmgNames(version)) {
        const url = `${R2_PUBLIC_BASE}/${name}`
        const head = run('curl', ['-sI', '-o', '/dev/null', '-w', '%{http_code} %{size_download}', '-L', url])
        const status = head.out.trim().split(' ')[0]

        if (status !== '200') {
            fail(`${name} not reachable`, `HTTP ${status}`, 'do not update the website until this serves')
            continue
        }

        // Compare the advertised length against the local artifact: a truncated
        // upload also answers 200.
        const lengthProbe = run('curl', ['-sI', '-L', url])
        const remote = Number(/content-length:\s*(\d+)/i.exec(lengthProbe.out)?.[1] ?? 0)
        const local = statSync(join(RELEASE_DIR, name)).size

        if (remote === local) pass(name, `200, ${(remote / 1024 / 1024).toFixed(0)}MB matches local`)
        else fail(`${name} size mismatch`, `remote ${remote} vs local ${local}`, 're-upload')
    }
}

// ---------------------------------------------------------------------------
// Step 2 — website
// ---------------------------------------------------------------------------

const currentSiteVersion = () => linkedVersion(readFileSync(join(SITE_DIR, SITE_LINK_FILES[0]), 'utf-8'))

/** True when it wrote the new links — only then is there something of ours to commit. */
function updateWebsite(version) {
    section('Website links')

    checkWebsiteUpToDate()
    checkWebsiteIsUntouched(version)
    if (failed) return false

    const previous = currentSiteVersion()
    if (!previous) {
        fail('could not read current version from the site', SITE_LINK_FILES[0])
        return false
    }
    if (previous === version) {
        pass('already at this version', version)
        return false
    }
    pass('current site version', previous)

    let changed = 0
    for (const rel of SITE_LINK_FILES) {
        const path = join(SITE_DIR, rel)
        if (!existsSync(path)) {
            fail(`missing ${rel}`)
            continue
        }
        const before = readFileSync(path, 'utf-8')
        const after = withLinksTo(before, previous, version)
        if (after !== before) {
            writeFileSync(path, after)
            changed++
            pass(rel, 'updated')
        } else {
            warn(rel, 'no download URL found')
        }
    }

    if (changed === 0) {
        fail('no files were updated')
        return false
    }

    // A file outside the known list would leave the old build linked somewhere.
    const stale = run('grep', ['-rn', `cli-manager-${previous}-`, '--include=*.tsx', '--include=*.ts', '.'], { cwd: SITE_DIR })
        .out.split('\n').filter((l) => l && !l.includes('node_modules'))
    if (stale.length === 0) pass('no stale version references remain')
    else fail('stale references still present', stale.slice(0, 3).join(' | '), 'add those files to SITE_LINK_FILES')
    return true
}

/** Publishes the commit that was looked at, by its id: what reached `main` or the checkout since then stays here. */
function pushLinkCommit(version) {
    const branch = websiteBranch()
    if (branch !== 'main') {
        fail('website left main while this ran', branch, 'nothing was published; a person looks at the website repository')
        return
    }
    const waiting = readWaitingLinkCommit(version)
    if (!waiting) return
    if (waiting.sha) {
        const push = siteGit('push', 'origin', `${waiting.sha}:refs/heads/main`)
        if (!push.ok) {
            const moved = /\[(remote )?rejected\]/.test(push.out)
            fail(
                'push failed',
                linesOf(push.out).filter((l) => !l.startsWith('hint:')).slice(-2).join(' '),
                moved ? 'origin/main refused it or moved meanwhile; a person looks at both' : 'run this again; it publishes the link commit'
            )
            return
        }
        if (siteGit('rev-list', '--count', `origin/main..${waiting.sha}`).stdout.trim() !== '0') {
            fail('push said it worked, but origin/main does not have the link commit', waiting.line)
            return
        }
    }

    const served = linkedVersion(siteGit('cat-file', 'blob', `origin/main:${SITE_LINK_FILES[0]}`).stdout)
    if (served === version) pass('origin/main links to this version', version)
    else fail('origin/main does not link to this version', served ?? 'no link found', 'a person looks at the website repository')
}

function commitWebsite(version, wroteLinks) {
    section('Website publish')

    if (wroteLinks) {
        // only these files, as they are on disk: what someone staged beside them stays theirs
        const commit = siteGit('commit', '-m', linkCommitSubject(version), '--', ...SITE_LINK_FILES)
        if (!commit.ok) {
            fail('commit failed', commit.out.split('\n')[0])
            return
        }
    } else pass('nothing to commit')

    pushLinkCommit(version)
}

// ---------------------------------------------------------------------------
// Step 3 — changelog
// ---------------------------------------------------------------------------

function insertChangelog(version, notesPath) {
    section('Changelog')

    if (!existsSync(notesPath)) {
        fail('notes file not found', notesPath)
        return
    }
    const notes = JSON.parse(readFileSync(notesPath, 'utf-8'))

    const existing = psql(['-t', '-A', '-c', `select count(*) from changelogs where version = 'v${version}'`])
    const count = existing.stdout.trim()
    if (!existing.ok || !/^\d+$/.test(count)) {
        const why = existing.ok ? 'psql did not answer with a number' : psqlFailure(existing)
        fail('could not ask whether the changelog entry exists', why, 'nothing was inserted; run this again')
        return
    }
    if (count !== '0') {
        pass('changelog entry already exists', `v${version}`)
        return
    }

    const date = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    const jsonList = (items) => JSON.stringify((items ?? []).map((text) => ({ text })))

    // Values go through psql variables so quotes in the text cannot break the
    // statement or inject SQL. The SQL must arrive on **stdin**: psql does not
    // interpolate :'var' in a -c command string, it forwards it to the server
    // verbatim and the server rejects it as a syntax error.
    const sql = `
        INSERT INTO changelogs (version, date, title, description, improvements, fixes, is_featured)
        VALUES (:'v', :'d', :'t', :'desc', :'imp'::jsonb, :'fix'::jsonb, true);
    `
    const result = psql([
        '-v', 'ON_ERROR_STOP=1',
        '-v', `v=v${version}`,
        '-v', `d=${date}`,
        '-v', `t=${notes.title}`,
        '-v', `desc=${notes.description}`,
        '-v', `imp=${jsonList(notes.improvements)}`,
        '-v', `fix=${jsonList(notes.fixes)}`
    ], { input: sql })

    if (!result.ok) {
        fail('insert failed', psqlFailure(result))
        return
    }

    const readBack = psql(['-t', '-A', '-F', '|', '-c', `select version, date, title from changelogs where version = 'v${version}'`])
    if (!readBack.ok) fail('inserted but not read back', psqlFailure(readBack), 'check the table manually')
    else if (readBack.stdout.trim()) pass('changelog inserted', readBack.stdout.trim())
    else fail('inserted but not readable back', 'check the table manually')
}

// ---------------------------------------------------------------------------

function distribution(release) {
    if (!release) return 'stop'
    return release.optional ? 'skip' : 'distribute'
}

function main() {
    const args = process.argv.slice(2)
    const checkOnly = args.includes('--check')
    const skipChangelog = args.includes('--skip-changelog')
    const vi = args.indexOf('--version')
    const version = vi === -1 ? null : args[vi + 1]
    const ni = args.indexOf('--notes')
    const notesPath = ni === -1 ? null : args[ni + 1]

    if (!version) {
        console.error('Usage: node scripts/post-release.cjs --version X.Y.Z [--notes notes.json] [--check] [--skip-changelog]')
        return 1
    }

    log(`CLI Manager post-release${checkOnly ? ' preflight' : ''} — v${version}`)
    if (/^\d+\.\d+\.\d+$/.test(version)) {
        const action = distribution(readRelease(version))
        if (!checkOnly && action === 'stop') {
            fail('could not confirm the published release on GitHub', `v${version} — nothing distributed`)
            return 1
        }
        if (action === 'skip') {
            log(`Optional release v${version} — skipping R2, website links and changelog.`)
            return 0
        }
    }
    loadReleaseEnv()
    preflight(version, { skipChangelog })

    if (failed) {
        log('\nPREFLIGHT FAILED — nothing was uploaded or published.')
        return 1
    }
    if (checkOnly) {
        log('\nPreflight passed.')
        return 0
    }

    uploadToR2(version)
    verifyR2(version)
    if (failed) {
        log('\nR2 STEP FAILED — website not touched, so it still points at the previous release.')
        return 1
    }

    const wroteLinks = updateWebsite(version)
    if (failed) {
        log('\nWEBSITE UPDATE FAILED — nothing committed.')
        return 1
    }
    commitWebsite(version, wroteLinks)

    if (!skipChangelog) {
        if (!notesPath) warn('changelog skipped', 'no --notes given')
        else insertChangelog(version, notesPath)
    }

    log(`\n${failed ? 'COMPLETED WITH FAILURES' : 'DONE'} — v${version} distributed.`)
    if (!failed) log(`Next: connected Macs — node scripts/update-hosts.cjs --version ${version} --check`)
    return failed ? 1 : 0
}

if (require.main === module) process.exit(main())

module.exports = { distribution, checkWebsiteUpToDate, hasFailed: () => failed }
