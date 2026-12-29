import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PluginInstaller, type GitRunner } from '../../src/main/plugins/pluginInstall'
import { PLUGIN_MANIFEST_FILE } from '../../src/shared/plugins'

const manifest = { id: 'sample', name: 'Sample', version: '1.0.0' }
const pin = { id: manifest.id, repo: 'example/sample', commit: 'a'.repeat(40) }

test.describe('T2056 · a plugin for another Mac', () => {
    let root: string
    let stagingRoot: string
    let pluginsRoot: string

    test.beforeEach(() => {
        root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-pin-')), 'test.noindex')
        stagingRoot = path.join(root, 'staging')
        pluginsRoot = path.join(root, 'plugins')
    })

    test.afterEach(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }))

    test('the approved commit is installed and Other Macs keeps the local copy', async () => {
        const dir = path.join(root, pin.repo)
        fs.mkdirSync(dir, { recursive: true })
        const git = (...args: string[]) => execFileSync('git', [
            '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args
        ], { cwd: dir, encoding: 'utf8' }).trim()
        git('init', '-q', '-b', 'main')
        fs.writeFileSync(path.join(dir, PLUGIN_MANIFEST_FILE), JSON.stringify(manifest))
        git('add', '-A')
        git('commit', '-q', '-m', 'first')
        const commit = git('rev-parse', 'HEAD')
        fs.writeFileSync(path.join(dir, PLUGIN_MANIFEST_FILE), JSON.stringify({ ...manifest, version: '2.0.0' }))
        git('commit', '-qam', 'second')
        git('branch', commit)
        let now = 0
        const installer = new PluginInstaller({ stagingRoot, pluginsRoot, cloneUrl: (repo) => path.join(root, repo), now: () => now })
        const answer = await installer.previewPinned({ ...pin, commit }, [])
        if (answer.status !== 'ok') throw new Error(answer.status)
        const saved = await installer.approve(answer.preview.token)
        if ('error' in saved) throw new Error(saved.error)
        expect(saved.record.source).toEqual({ kind: 'github', repo: pin.repo, commit })
        const contents = () => JSON.parse(fs.readFileSync(path.join(saved.record.dir, PLUGIN_MANIFEST_FILE), 'utf8'))
        expect(contents()).toEqual(manifest)
        expect(fs.existsSync(path.join(saved.record.dir, '.git'))).toBe(false)
        expect(fs.readdirSync(stagingRoot)).toEqual([])

        const other = await installer.previewInstalled(saved.record)
        if (other.status !== 'ok') throw new Error(other.status)
        expect(other.preview.otherMacs).toBe(true)
        expect(other.preview.source).toEqual(saved.record.source)
        expect(await installer.approve(other.preview.token)).toHaveProperty('error')
        expect(contents()).toEqual(manifest)
        const renewed = await installer.previewInstalled(saved.record)
        if (renewed.status !== 'ok') throw new Error(renewed.status)
        now += 15 * 60_000
        expect(installer.peek(renewed.preview.token)).toBeNull()
        expect((await installer.previewInstalled({ ...saved.record, source: { kind: 'folder', path: dir } })).status).toBe('refused')
    })

    test('only an exact GitHub pin can start a clone', async () => {
        let calls = 0
        const installer = new PluginInstaller({ stagingRoot, pluginsRoot, git: async () => { calls++; return '' } })
        for (const invalid of [{ commit: 'main' }, { commit: pin.commit.slice(0, 12) }, { repo: 'example/sample@main' }, { repo: '../sample' }, { id: '../other' }]) {
            expect((await installer.previewPinned({ ...pin, ...invalid }, [])).status).toBe('refused')
        }
        expect(calls).toBe(0)
    })

    test('a failed clone reports the reason without copying Git output', async () => {
        const git: GitRunner = async (args) => {
            fs.mkdirSync(args[args.length - 1])
            throw new Error('Authentication failed for private details')
        }
        const installer = new PluginInstaller({ stagingRoot, pluginsRoot, git })
        expect(await installer.previewPinned(pin, [])).toEqual({ status: 'refused', message: 'Could not clone — Git needs access on that Mac' })
        expect(fs.readdirSync(stagingRoot)).toEqual([])
    })

    for (const [label, reason] of [
        ['different HEAD', /commit/i],
        ['different plugin', /id/i],
        ['invalid manifest', /JSON/],
        ['too many files', /5000 files/],
        ['oversized contents', /200 MB/]
    ] as const) {
        test(`${label} leaves no candidate`, async () => {
            const git: GitRunner = async (args, cwd) => {
                if (args[0] === 'clone') fs.mkdirSync(args[args.length - 1])
                if (args[0] === 'checkout') {
                    const id = label === 'different plugin' ? 'another' : manifest.id
                    fs.writeFileSync(path.join(cwd, PLUGIN_MANIFEST_FILE), label === 'invalid manifest' ? '{' : JSON.stringify({ ...manifest, id }))
                    if (label === 'too many files') {
                        for (let i = 0; i < 5000; i++) fs.writeFileSync(path.join(cwd, String(i)), '')
                    }
                    if (label === 'oversized contents') {
                        const large = path.join(cwd, 'large')
                        fs.writeFileSync(large, '')
                        fs.truncateSync(large, 201 * 1024 * 1024)
                    }
                }
                if (args[0] === 'rev-parse') return label === 'different HEAD' ? 'b'.repeat(40) : pin.commit
                return ''
            }
            const installer = new PluginInstaller({ stagingRoot, pluginsRoot, git })
            expect(await installer.previewPinned(pin, [])).toMatchObject({ status: 'refused', message: expect.stringMatching(reason) })
            expect(fs.readdirSync(stagingRoot)).toEqual([])
            expect(fs.existsSync(pluginsRoot)).toBe(false)
        })
    }
})
