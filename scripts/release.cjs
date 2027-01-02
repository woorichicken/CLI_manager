#!/usr/bin/env node
/**
 * Release orchestrator for macOS builds.
 *
 * Exists because a release has many preconditions that are invisible until they
 * fail, and the expensive step (a signed, notarized build) is the one that
 * surfaces them. On 2026-08-17 a build ran for minutes and then died at
 * notarization with "a required agreement is missing or has expired" — an
 * account-level problem that a single API call could have reported up front.
 *
 * So: everything cheap and everything checkable runs first, the build runs
 * second, and the artifacts are verified before anything is published.
 *
 * Usage:
 *   node scripts/release.cjs --check                    # preflight only, no changes
 *   node scripts/release.cjs --version 1.7.0            # full release
 *   node scripts/release.cjs --version 1.7.0 --build    # preflight + build + verify, stop
 *   node scripts/release.cjs --version 1.7.0 --publish  # verify existing build, publish
 *   node scripts/release.cjs --version 1.7.0 --publish --optional  # GitHub prerelease
 *
 * The build takes ~12 minutes and the publish steps take seconds. Splitting them
 * means a build interrupted by a session timeout, a laptop lid, or a killed
 * terminal costs only the build — the artifacts survive and `--publish` picks
 * them up. Two runs were lost to exactly that before the split existed.
 *
 * Nothing is published until every gate has passed. On a build failure the
 * output directory is removed, because a signed-but-unnotarized app sitting in
 * `release/` is the kind of artifact that gets uploaded by mistake.
 */

const { execFileSync, execSync, spawnSync } = require('child_process')
const { existsSync, readFileSync, writeFileSync, rmSync, renameSync, readdirSync } = require('fs')
const { tmpdir } = require('os')
const { join } = require('path')
const { checkAppChips, describeWrong } = require('./app-chips.cjs')

const ROOT = join(__dirname, '..')
const RELEASE_DIR = join(ROOT, 'release')

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

let failed = false

const log = (msg) => console.log(msg)
const pass = (name, detail) => log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
const warn = (name, detail) => log(`  WARN  ${name}${detail ? ` — ${detail}` : ''}`)

function fail(name, detail, fix) {
    failed = true
    log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
    if (fix) log(`        → ${fix}`)
}

function section(title) {
    log(`\n${title}`)
}

function run(cmd, args, options = {}) {
    return execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf-8', stdio: 'pipe', ...options })
}

/**
 * Runs a command and returns its combined output, never throwing.
 *
 * Both streams are captured deliberately. `spctl` and `codesign` write their
 * entire report to stderr, so a stdout-only read returns an empty string and
 * every pattern match fails — which is how a correctly notarized 1.7.0 build
 * was reported as unsigned and unnotarized.
 */
function tryRun(cmd, args, options = {}) {
    const result = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf-8', ...options })
    const out = `${result.stdout ?? ''}${result.stderr ?? ''}`
    return { ok: result.status === 0 && !result.error, out, status: result.status }
}

// ---------------------------------------------------------------------------
// Preflight — ordered cheapest first so failures come back fast
// ---------------------------------------------------------------------------

function checkGitState() {
    section('Git')

    const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
    if (branch === 'main') pass('on main', branch)
    else fail('not on main', branch, 'git checkout main')

    // Only package.json may be dirty: this script edits it itself.
    const dirty = run('git', ['status', '--porcelain'])
        .split('\n')
        .filter(Boolean)
        .filter((line) => !line.startsWith('??'))
        .filter((line) => !line.endsWith('package.json'))
    if (dirty.length === 0) pass('working tree clean')
    else fail('uncommitted changes', dirty.join(', '), 'commit or stash them first')

    tryRun('git', ['fetch', 'origin', '--tags', '--quiet'])

    const ahead = run('git', ['log', '--oneline', 'origin/main..HEAD']).split('\n').filter(Boolean)
    if (ahead.length === 0) pass('main is pushed')
    else
        fail(
            'unpushed commits',
            `${ahead.length}: ${ahead[0]}`,
            'git push origin main — a published build must be reproducible from source'
        )

    const behind = run('git', ['log', '--oneline', 'HEAD..origin/main']).split('\n').filter(Boolean)
    if (behind.length === 0) pass('main is up to date')
    else fail('local main is behind origin', `${behind.length} commit(s)`, 'git pull --ff-only')
}

function checkVersion(version) {
    section('Version')

    if (!/^\d+\.\d+\.\d+$/.test(version)) {
        fail('malformed version', version, 'use MAJOR.MINOR.PATCH')
        return
    }

    const current = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8')).version
    pass('current version', current)

    const tags = run('git', ['tag', '-l']).split('\n')
    if (tags.includes(`v${version}`)) {
        fail('tag already exists', `v${version}`, 'pick a new version — republishing replaces assets users already downloaded')
        return
    }

    const existing = tryRun('gh', ['release', 'view', `v${version}`, '--json', 'tagName'])
    if (existing.ok) fail('release already exists on GitHub', `v${version}`, 'pick a new version')
    else pass('version is unused', `v${version}`)
}

function checkToolchain() {
    section('Toolchain')

    for (const [tool, args] of [
        ['node', ['--version']],
        ['pnpm', ['--version']],
        ['gh', ['--version']]
    ]) {
        const result = tryRun(tool, args)
        if (result.ok) pass(tool, result.out.split('\n')[0].trim())
        else fail(`${tool} not available`, '', `install ${tool}`)
    }

    const auth = tryRun('gh', ['auth', 'status'])
    if (auth.ok) {
        const account = /Logged in to \S+ account (\S+)/.exec(auth.out)?.[1]
        pass('gh authenticated', account ?? '')
        const previous = require('./github-release.cjs').readRelease()
        if (previous) log(`Previous required tag for release notes — v${previous.version}`)
        else warn('previous required tag unknown', 'check GitHub Releases before writing release notes')
    } else {
        fail('gh not authenticated', '', 'gh auth login')
    }
}

/**
 * pnpm keeps a copy of the lockfile it last installed from in node_modules. When
 * it differs from the committed one, node_modules is from an older install and
 * the build ships those packages — v1.13.0 nearly shipped simple-git 3.36.0
 * while package.json asked for ^4.0.2. Read-only: preflight changes nothing.
 */
function checkInstalledDependencies() {
    section('Dependencies')

    const installed = join(ROOT, 'node_modules', '.pnpm', 'lock.yaml')
    const committed = join(ROOT, 'pnpm-lock.yaml')
    const reinstall = 'pnpm install --frozen-lockfile && pnpm exec electron-builder install-app-deps'
    if (!existsSync(installed)) {
        fail('node_modules not installed', '', reinstall)
        return
    }
    if (readFileSync(installed, 'utf-8') === readFileSync(committed, 'utf-8')) {
        pass('node_modules matches pnpm-lock.yaml')
    } else {
        fail('node_modules is from another lockfile', 'the build would ship the old packages', reinstall)
    }
}

function checkSigning() {
    section('Code signing')

    const identities = tryRun('security', ['find-identity', '-v', '-p', 'codesigning'])
    const match = /Developer ID Application: ([^"]+)\(([A-Z0-9]+)\)/.exec(identities.out ?? '')
    if (match) pass('Developer ID certificate', `${match[1].trim()} (${match[2]})`)
    else fail('no Developer ID certificate in keychain', '', 'import the signing certificate')

    for (const name of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) {
        if (process.env[name]) pass(name)
        else fail(`${name} is not set`, '', 'export it before releasing — the build signs and notarizes')
    }
}

/**
 * The check this script was written for.
 *
 * `notarytool history` is a read-only call that exercises the same credentials
 * and the same account agreements as the submission at the end of a build. If
 * it fails here, the build would have failed after several minutes of work.
 */
function checkNotarizationAccess() {
    section('Notarization access')

    const { APPLE_ID, APPLE_TEAM_ID, APPLE_APP_SPECIFIC_PASSWORD } = process.env
    if (!APPLE_ID || !APPLE_TEAM_ID || !APPLE_APP_SPECIFIC_PASSWORD) {
        fail('cannot check', 'Apple credentials missing', 'see above')
        return
    }

    const result = tryRun('xcrun', [
        'notarytool', 'history',
        '--apple-id', APPLE_ID,
        '--team-id', APPLE_TEAM_ID,
        '--password', APPLE_APP_SPECIFIC_PASSWORD
    ])

    // notarytool reports errors on stdout and still exits 0, so the output has
    // to be inspected rather than the exit status trusted.
    const output = result.out ?? ''

    if (/A required agreement is missing or has expired/.test(output)) {
        fail(
            'Apple agreement not in effect',
            'notarization returns HTTP 403',
            'accept the pending agreement at https://developer.apple.com/account (Account Holder), then re-run'
        )
        return
    }
    if (/HTTP status code: 401|Unable to authenticate/.test(output)) {
        fail('Apple credentials rejected', 'HTTP 401', 'regenerate the app-specific password at appleid.apple.com')
        return
    }
    if (/Error:/.test(output)) {
        fail('notarization service unavailable', output.split('\n')[0].trim(), 'resolve before building')
        return
    }

    pass('notarization reachable', 'agreements in effect')
}

function checkRepoHygiene() {
    section('Repository hygiene')
    const result = tryRun('node', [join(ROOT, 'scripts', 'prepublish-check.cjs'), '--exclude=design'])
    if (result.ok) pass('prepublish-check')
    else fail('prepublish-check failed', '', 'node scripts/prepublish-check.cjs --exclude=design')
}

/**
 * The DMG layout step runs a vendored Python script (dmg-builder/vendor/dmgbuild).
 * electron-builder tries `python3` from PATH and falls back to `python`, which
 * macOS no longer ships — so a broken `python3` surfaces as
 * "Command failed: which python", and the retry loop then reports an unrelated
 * hdiutil failure into a temp directory it has already cleaned up. Two builds
 * were lost to that disguise on 2026-09-23.
 *
 * Measured that day: Homebrew python 3.14.7 cannot `import plistlib` — its
 * pyexpat links `_XML_SetAllocTrackerActivationThreshold`, which the system
 * libexpat does not export. Apple's /usr/bin/python3 works.
 *
 * So the gate proves a python before the build and pins it through PYTHON_PATH,
 * which is the hook electron-builder reads.
 */
function checkDmgPython() {
    section('DMG toolchain')

    const candidates = [process.env.PYTHON_PATH, 'python3', '/usr/bin/python3'].filter(Boolean)
    for (const candidate of candidates) {
        const probe = tryRun(candidate, ['-c', 'import plistlib, sys; print(sys.version.split()[0])'])
        if (probe.ok) {
            const resolved = candidate.includes('/') ? candidate : tryRun('which', [candidate]).out.trim() || candidate
            process.env.PYTHON_PATH = resolved
            pass('python for DMG layout', `${resolved} — ${probe.out.trim()}`)
            return
        }
        const reason = probe.out.split('\n').filter(Boolean).pop() ?? ''
        warn(`unusable python: ${candidate}`, reason.slice(0, 90))
    }

    fail(
        'no python can build the DMG layout',
        '',
        'install a python3 whose plistlib imports, or export PYTHON_PATH=/usr/bin/python3'
    )
}

// The renderer reads these at build time. A build without them ships with no feedback widget and
// nothing else changes — Settings just says "Not available in this build". Vite reads the same files.
const FEEDBACK_ENV_NAMES = ['VITE_DP_FEEDBACK_URL', 'VITE_DP_FEEDBACK_KEY']
const PRODUCTION_ENV_FILES = ['.env', '.env.local', '.env.production', '.env.production.local']
// Only the widget's lazily loaded chunk and the gate refer to the ingest; its path is unique enough.
const FEEDBACK_BUNDLE_MARKER = 'dp-agentation-ingest/'

function readBuildEnv(name) {
    if (process.env[name]) return process.env[name]
    let value = ''
    for (const file of PRODUCTION_ENV_FILES) {
        const path = join(ROOT, file)
        if (!existsSync(path)) continue
        for (const line of readFileSync(path, 'utf-8').split('\n')) {
            const match = new RegExp(`^\\s*${name}\\s*=\\s*(.*)$`).exec(line)
            // Later files win, as they do in Vite.
            if (match) value = match[1].trim().replace(/^['"]|['"]$/g, '')
        }
    }
    return value
}

function checkFeedbackEnv() {
    section('Feedback widget')
    for (const name of FEEDBACK_ENV_NAMES) {
        // Never print the value: the key is publishable but still stays out of logs.
        if (readBuildEnv(name)) pass(name)
        else fail(`${name} is not set`, '', 'add it to .env.local — see docs/operations/CLAUDE.md "Feedback widget"')
    }
}

/** Counts the ingest path in the built renderer: zero means the values never reached the bundle. */
function verifyFeedbackBundle() {
    const assets = join(ROOT, 'out', 'renderer', 'assets')
    if (!existsSync(assets)) {
        fail('out/renderer/assets missing', '', 'the renderer build did not run')
        return
    }
    const hits = readdirSync(assets)
        .filter((name) => name.endsWith('.js'))
        .filter((name) => readFileSync(join(assets, name), 'utf-8').includes(FEEDBACK_BUNDLE_MARKER)).length
    if (hits > 0) pass('feedback widget in bundle', `${hits} chunk(s)`)
    else fail('feedback widget missing from the bundle', '', 'VITE_DP_FEEDBACK_URL was empty at build time')
}

function checkBuildHealth({ skipTests }) {
    section('Build health')

    const typecheck = tryRun('pnpm', ['typecheck'])
    if (typecheck.ok) pass('typecheck')
    else fail('typecheck failed', '', 'pnpm typecheck')

    if (skipTests) {
        warn('tests skipped', '--skip-tests was passed')
        return
    }

    // The tests launch the app built in out/, and nothing else in preflight
    // rebuilds it — a leftover out/ from an older checkout tested the old app
    // five times (v1.8.0 · v1.12.2 · v1.13.1 · v1.14.1 · v1.15.0). Build first.
    log('  ....  building out/ for the tests')
    const build = tryRun('pnpm', ['build'], { stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 })
    if (build.ok) pass('build for tests')
    else {
        fail('build for tests failed', '', 'pnpm build')
        return
    }

    log('  ....  running tests (a few minutes)')
    const tests = tryRun('pnpm', ['test:term'], { stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 })
    if (tests.ok) {
        const count = (tests.out.match(/✓/g) ?? []).length
        pass('tests', `${count} passed`)
        return
    }

    // The captured output is the only record of what failed: a preflight that
    // says "tests failed" and throws the names away leaves an intermittent
    // failure untraceable, which is how one cost a release two build slots.
    const logPath = join(tmpdir(), `release-tests-${Date.now()}.log`)
    try {
        writeFileSync(logPath, tests.out)
    } catch {
        // Not being able to save the log must not hide the failure itself.
    }
    const failures = tests.out
        .split('\n')
        .filter((line) => /✘|✗|Error:|TimeoutError|failed|passed/.test(line))
        .slice(-12)
    fail('tests failed', failures.length ? `\n${failures.join('\n')}` : '', `pnpm test:term — full output: ${logPath}`)
}

// ---------------------------------------------------------------------------
// Build and verify
// ---------------------------------------------------------------------------

function setVersion(version) {
    const path = join(ROOT, 'package.json')
    const source = readFileSync(path, 'utf-8')
    const next = source.replace(/"version":\s*"[^"]+"/, `"version": "${version}"`)
    writeFileSync(path, next)
}

/**
 * Builds, and quarantines the output directory if anything goes wrong.
 *
 * A failed build can leave a signed-but-unnotarized `.app` behind. Gatekeeper
 * rejects it on the user's machine and it looks exactly like a good build in a
 * directory listing, so it must not survive at the path a publish step reads.
 *
 * It is *moved*, not deleted: the first failure here destroyed ten minutes of
 * completed notarization along with every clue about what went wrong, and
 * electron-builder does not always say. Quarantine keeps the evidence while
 * making the artifacts unpublishable.
 */
function buildMac() {
    section('Build')
    rmSync(RELEASE_DIR, { recursive: true, force: true })

    try {
        execSync('pnpm build:mac', { cwd: ROOT, stdio: 'inherit' })
    } catch (error) {
        const signal = error?.signal
        log(
            signal
                ? `\n  Build was terminated by ${signal} — this is an external kill, not a build error.`
                : '\n  Build failed.'
        )

        if (existsSync(RELEASE_DIR)) {
            const quarantine = join(ROOT, `release-failed-${Date.now()}`)
            try {
                renameSync(RELEASE_DIR, quarantine)
                log(`  Artifacts moved to ${quarantine.replace(ROOT + '/', '')}/ — inspect, then delete.`)
            } catch {
                rmSync(RELEASE_DIR, { recursive: true, force: true })
                log('  release/ removed (could not quarantine).')
            }
        }
        return false
    }
    return true
}

// electron-builder names the folder of the x64 app without its chip.
const BUILT_APPS = [
    { arch: 'arm64', folder: 'mac-arm64' },
    { arch: 'x64', folder: 'mac' }
]

/** Gatekeeper's own verdict on a built app, who signed it, and whether everything in it is built for the app's chip. */
function verifyBuiltApp(arch, appPath) {
    if (!existsSync(appPath)) {
        fail(`${arch} app not found`, appPath)
        return
    }

    const spctl = tryRun('spctl', ['-a', '-vvv', '-t', 'install', appPath])
    if (/source=Notarized Developer ID/.test(spctl.out ?? '')) {
        pass(`${arch} notarized`, 'Gatekeeper accepts the app')
    } else {
        fail(
            `${arch} app is not notarized`,
            (spctl.out ?? '').split('\n').slice(0, 2).join(' ').trim(),
            'do not publish — users would hit a Gatekeeper block on first launch'
        )
    }

    const sign = tryRun('codesign', ['-dv', '--verbose=2', appPath])
    const team = /TeamIdentifier=(\S+)/.exec(sign.out ?? '')?.[1]
    if (team && team !== 'not set') pass(`${arch} signed`, `team ${team}`)
    else fail(`${arch} app is not signed`)

    try {
        const { chip, count, wrong } = checkAppChips(appPath, arch)
        if (wrong.length === 0) pass(`${arch} programs`, `all ${count} built for ${chip}`)
        else fail(`${arch} app holds programs for another chip`, describeWrong(wrong), 'see scripts/after-pack.cjs')
    } catch (error) {
        fail(`${arch} programs could not be read`, error.message)
    }
}

/**
 * Confirms the artifacts are actually publishable.
 *
 * electron-builder can exit 0 with an app that Gatekeeper will reject, so the
 * question "is this notarized" is asked of the artifact, not of the build log.
 */
function verifyArtifacts(version) {
    section('Artifact verification')

    verifyFeedbackBundle()

    if (!existsSync(RELEASE_DIR)) {
        fail('no release directory')
        return []
    }

    const files = readdirSync(RELEASE_DIR)
    const expected = [
        `cli-manager-${version}-arm64.dmg`,
        `cli-manager-${version}-x64.dmg`,
        `cli-manager-${version}-arm64.zip`,
        `cli-manager-${version}-x64.zip`,
        'latest-mac.yml'
    ]

    const missing = expected.filter((name) => !files.includes(name))
    if (missing.length === 0) pass('all artifacts present', `${expected.length} files`)
    else fail('missing artifacts', missing.join(', '))

    // latest-mac.yml is what the updater reads; a stale version here silently
    // breaks auto-update for everyone.
    const manifestPath = join(RELEASE_DIR, 'latest-mac.yml')
    if (existsSync(manifestPath)) {
        const manifest = readFileSync(manifestPath, 'utf-8')
        if (new RegExp(`^version: ${version.replace(/\./g, '\\.')}$`, 'm').test(manifest)) {
            pass('latest-mac.yml version', version)
        } else {
            fail('latest-mac.yml version mismatch', manifest.split('\n')[0])
        }
    }

    for (const { arch, folder } of BUILT_APPS) verifyBuiltApp(arch, join(RELEASE_DIR, folder, 'CLI Manager.app'))

    return expected.filter((name) => files.includes(name)).map((name) => join(RELEASE_DIR, name))
}

// ---------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------

function createArgs({ version, optional, notesPath }, assets) {
    const args = ['release', 'create', `v${version}`, ...assets, '--title', `v${version}`]
    if (notesPath) args.push('--notes-file', notesPath)
    else args.push('--generate-notes')
    if (optional) args.push('--prerelease', '--latest=false')
    return args
}

function publishAndVerify(options, assets) {
    const { readRelease } = require('./github-release.cjs')
    const { version, optional } = options
    const previous = optional ? readRelease()?.version : undefined
    if (optional && !previous) {
        fail('could not identify the latest required release', 'nothing published')
        return 1
    }
    const notesPath = options.notesPath && existsSync(options.notesPath) ? options.notesPath : null
    const args = createArgs({ ...options, notesPath }, assets)
    if (options.publishOnly) setVersion(version)
    section('Publish')

    run('git', ['add', 'package.json'])
    run('git', ['commit', '-m', `chore: v${version} 릴리즈`])
    run('git', ['tag', `v${version}`])
    run('git', ['push', 'origin', 'main'])
    run('git', ['push', 'origin', `v${version}`])
    pass('pushed', `main + v${version}`)

    run('gh', args, { stdio: 'inherit' })

    const url = run('gh', ['release', 'view', `v${version}`, '--json', 'url', '--jq', '.url']).trim()
    pass('release created', url)
    verifyPublished(version, previous)
    log(`\n${failed ? 'PUBLISHED WITH WARNINGS' : 'DONE'} — ${url}`)
    if (optional) log('Optional release — leave the website and changelog on the required version.')
    else if (!options.publishOnly) log('Remaining manual steps: /solhun:changelog, /upload-to-r2, website download links.')
    return failed ? 1 : 0
}

function manifestChecks(version, previous) {
    const latest = { path: 'latest/download/latest-mac.yml', version: previous ?? version }
    return previous ? [{ path: `download/v${version}/latest-mac.yml`, version }, latest] : [latest]
}

function matchesManifest(text, version) {
    return /^version: (.+)$/m.exec(text)?.[1] === version
}

function optionalPublished(version, previous, tag, latest) {
    return tag?.version === version && tag.optional === true &&
        latest?.version === previous && latest.optional === false
}

const CURL_HTTP_ERROR = 22

/** The updater's real entry points, checked end to end after publishing. */
function verifyPublished(version, previous) {
    section('Post-publish verification')
    const { RELEASE_REPO, readRelease } = require('./github-release.cjs')
    if (previous) {
        if (optionalPublished(version, previous, readRelease(version), readRelease())) {
            pass('optional release', `v${version}, latest still v${previous}`)
        } else {
            fail('could not confirm optional release and unchanged latest', `expected optional v${version} and latest v${previous}`)
        }
    }

    for (const check of manifestChecks(version, previous)) {
        const result = tryRun('curl', ['-fsSL', `https://github.com/${RELEASE_REPO}/releases/${check.path}`])
        if (!result.ok) {
            if (previous || result.status === CURL_HTTP_ERROR) fail('could not fetch published manifest', check.path)
            else warn('could not fetch published manifest', 'check manually')
        } else if (matchesManifest(result.out, check.version)) {
            pass('updater manifest live', `${check.path} — version ${check.version}`)
        } else {
            fail('published manifest does not advertise this version', `${check.path} — expected ${check.version}`)
        }
    }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function parseArgs(args) {
    const { values } = require('node:util').parseArgs({
        args: args[0] === '--' ? args.slice(1) : args,
        options: {
            version: { type: 'string' }, notes: { type: 'string' },
            check: { type: 'boolean' }, build: { type: 'boolean' }, publish: { type: 'boolean' },
            optional: { type: 'boolean' }, 'skip-tests': { type: 'boolean' }
        }
    })
    if ([values.check, values.build, values.publish].filter(Boolean).length > 1) {
        throw new Error('choose only one of --check, --build and --publish')
    }
    if (values.version && !/^\d+\.\d+\.\d+$/.test(values.version)) throw new Error('use --version X.Y.Z')
    return {
        version: values.version, notesPath: values.notes, optional: values.optional ?? false,
        checkOnly: values.check, buildOnly: values.build, publishOnly: values.publish, skipTests: values['skip-tests']
    }
}

function main() {
    let options
    try {
        options = parseArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error.message)
        return 1
    }
    const { checkOnly, buildOnly, publishOnly, skipTests, version, notesPath, optional } = options

    if (!checkOnly && !version) {
        console.error('Usage: node scripts/release.cjs --version X.Y.Z [--notes file] [--skip-tests] [--optional]')
        console.error('       node scripts/release.cjs --check')
        return 1
    }

    const phase = checkOnly ? 'preflight' : buildOnly ? 'build' : publishOnly ? 'publish' : 'full'
    log(`CLI Manager release — ${phase}${optional ? ' (optional)' : ''}${version ? ` v${version}` : ''}`)

    // Publishing an already-built tree re-runs only the checks that can still
    // change between build and publish, then verifies the artifacts on disk.
    if (publishOnly) {
        checkToolchain()
        checkGitState()
        const assets = verifyArtifacts(version)
        if (failed) {
            log('\nARTIFACT VERIFICATION FAILED — nothing published.')
            return 1
        }
        return publishAndVerify(options, assets)
    }

    checkToolchain()
    checkGitState()
    checkInstalledDependencies()
    if (version) checkVersion(version)
    checkSigning()
    checkNotarizationAccess()
    checkDmgPython()
    checkRepoHygiene()
    checkFeedbackEnv()
    checkBuildHealth({ skipTests })

    if (failed) {
        log('\nPREFLIGHT FAILED — nothing was built or published.')
        return 1
    }
    log('\nPreflight passed.')

    if (checkOnly) return 0

    setVersion(version)
    if (!buildMac()) {
        run('git', ['checkout', 'package.json'])
        log('\nBUILD FAILED — version reverted, release/ removed, nothing published.')
        return 1
    }

    const assets = verifyArtifacts(version)
    if (failed) {
        run('git', ['checkout', 'package.json'])
        log('\nARTIFACT VERIFICATION FAILED — nothing published.')
        return 1
    }

    if (buildOnly) {
        // Leave package.json bumped: --publish reads the same version and the
        // artifacts on disk already carry it.
        log(`\nBUILD OK — artifacts verified in release/.`)
        log(`Next: node scripts/release.cjs --version ${version} --publish${optional ? ' --optional' : ''}${notesPath ? ` --notes ${notesPath}` : ''}`)
        return 0
    }

    return publishAndVerify(options, assets)
}

if (require.main === module) process.exit(main())

module.exports = {
    checkInstalledDependencies, checkRepoHygiene, verifyArtifacts, hasFailed: () => failed,
    parseArgs, createArgs, manifestChecks, matchesManifest, optionalPublished
}
