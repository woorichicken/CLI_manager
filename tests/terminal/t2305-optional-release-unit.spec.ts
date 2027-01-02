import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const release = require('../../scripts/release.cjs')
const post = require('../../scripts/post-release.cjs')
const hosts = require('../../scripts/update-hosts.cjs')

const version = '2.2.0'
const previous = '2.1.0'
const metadata = (v: string, optional: boolean) => ({ tag_name: 'v' + v, prerelease: optional, draft: false })
const args = ['--version', version, '--publish', '--notes', 'notes.md']

test('T2305 default creation keeps the ordinary tag and only --optional marks a prerelease', () => {
    const stable = release.parseArgs(args)
    const regular = ['release', 'create', 'v' + version, 'a.zip', '--title', 'v' + version, '--notes-file', 'notes.md']
    expect(release.createArgs(stable, ['a.zip'])).toEqual(regular)
    for (const phase of [[], ['--publish'], ['--build']]) {
        const optional = release.parseArgs(['--version', version, '--optional', ...phase])
        expect(release.createArgs(optional, ['a.zip'])).toEqual([
            ...regular.slice(0, -2), '--generate-notes', '--prerelease', '--latest=false'
        ])
    }
    expect(() => release.parseArgs([...args, '--optionl'])).toThrow()
})

test('T2305 verify the exact tag and the previous required version, including consecutive optional releases', () => {
    const plan = release.manifestChecks(version, previous)
    expect(plan).toEqual([
        { path: 'download/v2.2.0/latest-mac.yml', version },
        { path: 'latest/download/latest-mac.yml', version: previous }
    ])
    expect(release.manifestChecks(version)).toEqual([{ path: 'latest/download/latest-mac.yml', version }])
    expect(release.matchesManifest('version: 2.2.0\n', version)).toBe(true)
    expect(release.matchesManifest('version: 2.2.0\n', previous)).toBe(false)
    expect(release.matchesManifest('version: 2.2.0-beta.1\n', version)).toBe(false)
    expect(release.matchesManifest('', previous)).toBe(false)
})

test('T2305 promotion, a changed latest tag or an unknown answer fails optional verification', () => {
    const tag = { version, optional: true }
    const latest = { version: previous, optional: false }
    expect(release.optionalPublished(version, previous, tag, latest)).toBe(true)
    expect(release.optionalPublished(version, previous, { ...tag, optional: false }, latest)).toBe(false)
    expect(release.optionalPublished(version, previous, tag, { version: '2.1.1', optional: false })).toBe(false)
    expect(release.optionalPublished(version, previous, tag, tag)).toBe(false)
    expect(release.optionalPublished(version, previous, tag, null)).toBe(false)
    expect(release.optionalPublished(version, previous, null, latest)).toBe(false)
})

test('T2305 distribution follows the requested GitHub tag even when --optional was omitted', () => {
    const { parseRelease } = require('../../scripts/github-release.cjs')
    const optional = parseRelease(metadata(version, true), version)
    const required = parseRelease(metadata(version, false), version)
    expect(post.distribution(optional)).toBe('skip')
    expect(post.distribution(required)).toBe('distribute')
    expect(hosts.releaseNotice(optional)).toContain('Optional release v2.2.0')
    expect(hosts.releaseNotice(required)).toBe('')
    expect(hosts.dmgUrl(optional.version, 'arm64')).toContain('/download/v2.2.0/cli-manager-2.2.0-arm64.dmg')
    for (const bad of [null, {}, metadata(previous, false), { ...metadata(version, false), draft: true },
        { ...metadata(version, false), prerelease: 'false' }]) {
        expect(post.distribution(parseRelease(bad, version))).toBe('stop')
    }
    expect(parseRelease(metadata(previous, false))).toEqual({ version: previous, optional: false })
    expect(parseRelease(metadata(version, true))).toBeNull()
})

function verification(httpStatus: number) {
    const lines: string[] = []
    const calls: string[] = []
    const spawnSync = (tool: string, flags: string[]) => {
        if (tool === 'curl') {
            calls.push(flags.at(-1)!)
            if (httpStatus === 0) return { status: 6 }
            if (httpStatus === 200) return { status: 0, stdout: 'version: ' + version }
            const failOnHttpError = flags.some(flag => /^-\w*f/.test(flag))
            return failOnHttpError ? { status: 22 } : { status: 0, stdout: 'HTTP ' + httpStatus }
        }
        if (flags[0] === '--version' || flags[0] === 'auth') return { status: 0, stdout: 'ok' }
        throw new Error('Unexpected command: ' + tool)
    }
    const source = readFileSync(require.resolve('../../scripts/release.cjs'), 'utf8')
    const probe = runInNewContext(source + '\n;({ verifyPublished, checkToolchain, hasFailed: module.exports.hasFailed })', {
        module: {}, __dirname, console: { log: (line: string) => lines.push(line) },
        require(name: string) {
            if (name === 'child_process') return { spawnSync }
            if (name === 'path') return require('node:path')
            if (name === './github-release.cjs') return {
                RELEASE_REPO: 'fixture/repo',
                readRelease: (v?: string) => v ? { version: v, optional: true } : { version: previous, optional: false }
            }
            return {}
        }
    })
    return { probe, lines, calls }
}

for (const status of [403, 404, 503]) {
    test(`T2305 HTTP ${status} for the required manifest fails post-publish verification`, () => {
        const { probe, lines, calls } = verification(status)
        probe.verifyPublished(version)
        expect(calls).toEqual(['https://github.com/fixture/repo/releases/latest/download/latest-mac.yml'])
        expect(probe.hasFailed(), lines.join('\n')).toBe(true)
    })
}

test('T2305 a matching required manifest passes and a transport failure still warns', () => {
    const success = verification(200)
    success.probe.verifyPublished(version)
    expect(success.probe.hasFailed()).toBe(false)
    const offline = verification(0)
    offline.probe.verifyPublished(version)
    expect(offline.probe.hasFailed()).toBe(false)
    expect(offline.lines.join('\n')).toContain('WARN')
})

test('T2305 preflight prints the previous required tag as the starting point for release notes', () => {
    const { probe, lines } = verification(200)
    probe.checkToolchain()
    expect(lines).toContain('Previous required tag for release notes — v' + previous)
})
