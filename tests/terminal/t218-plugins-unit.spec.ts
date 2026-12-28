import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { parsePluginManifest, pluginNetworkOrigin, pluginRelativePath, versionSatisfies } from '../../src/main/plugins/pluginManifest'
import { PluginInstaller, installWarnings, parseGithubSpec } from '../../src/main/plugins/pluginInstall'
import { PluginManager, PLUGINS_STORE_KEY, readMentionItems } from '../../src/main/plugins/PluginManager'
import { PluginPanelTokens, PLUGIN_PANEL_BRIDGE, pluginPanelBase, pluginPanelContentSecurityPolicy, servePluginPanel } from '../../src/main/plugins/pluginPanel'
import { PluginServer, RestartBudget } from '../../src/main/plugins/PluginServer'
import { PLUGIN_MENTION_TIMEOUT_MS, PLUGIN_ORIGIN, PLUGIN_PANEL_SANDBOX } from '../../src/shared/plugins'
import { PLUGIN_MENTION_TRIGGERS, pluginMentionTriggerError } from '../../src/shared/plugins'

/**
 * T218 — plugins in main (decision 0016), Electron-free:
 *
 *  - the manifest: what runs and what the panel may reach is refused when it could leave the folder or not fit a CSP
 *  - the app version range, the GitHub spec
 *  - the server process: JSON lines both ways, errors and timeouts, the log, the restart budget (3 a minute, fake clock)
 *  - install: a folder in place, `owner/repo@ref` from a local Git repository (pinned commit, no `.git`, diff on update,
 *    candidate thrown away on cancel and failure, the same id refused)
 *  - the manager: global switch off = nothing runs; `@` groups in install order, a slow plugin skipped; a crash past
 *    the budget turns it off with the reason; a panel's call only reaches a running plugin
 *  - the panel scheme: the policy, the bridge, the path rules
 */

const FIXTURE = path.resolve(__dirname, '../fixtures/plugins/hello-todos')

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 't218-'))

function copyPlugin(to: string, edit?: (manifest: Record<string, unknown>) => void): string {
    fs.cpSync(FIXTURE, to, { recursive: true })
    if (edit) {
        const file = path.join(to, 'climanager-plugin.json')
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
        edit(manifest)
        fs.writeFileSync(file, JSON.stringify(manifest, null, 2))
    }
    return to
}

const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })

/** `<base>/owner/repo` as a Git repository holding the fixture, one commit. */
function makeRepo(base: string, repo = 'acme/hello-todos', edit?: (manifest: Record<string, unknown>) => void): { dir: string; first: string } {
    const dir = path.join(base, repo)
    fs.mkdirSync(dir, { recursive: true })
    copyPlugin(dir, edit)
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'first')
    return { dir, first: git(dir, 'rev-parse', 'HEAD').trim() }
}

class MemoryStore {
    data = new Map<string, unknown>()
    get(key: string): unknown {
        return this.data.get(key)
    }
    set(key: string, value: unknown): void {
        this.data.set(key, JSON.parse(JSON.stringify(value)))
    }
}

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 8000): Promise<void> {
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
        if (await check()) return
        await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error('timed out')
}

test.describe('T218 manifest', () => {
    test('a whole manifest reads into its fields', () => {
        const read = parsePluginManifest(fs.readFileSync(path.join(FIXTURE, 'climanager-plugin.json'), 'utf8'))
        expect(read).toEqual({
            manifest: {
                id: 'hello-todos',
                name: 'Hello Todos',
                version: '0.1.0',
                description: 'A test plugin: three todos in the @ menu and a panel that lists them.',
                requiresApp: '>=1.0.0',
                server: 'server.js',
                panel: { title: 'Todos', entry: 'panel/index.html' },
                mentions: { title: 'Todos', trigger: '@' },
                network: [],
                feedback: null
            }
        })
    })

    test('a path that leaves the folder, a hidden one or the wrong kind is refused', () => {
        const base = { id: 'abc', name: 'A', version: '1.0.0' }
        for (const server of ['../x.js', '/abs/x.js', '.hidden/x.js', 'a\\b.js', 'x.sh', 'x', 'a//b.js']) {
            expect('error' in parsePluginManifest(JSON.stringify({ ...base, server }))).toBe(true)
        }
        expect('error' in parsePluginManifest(JSON.stringify({ ...base, panel: { entry: 'panel.js' } }))).toBe(true)
        expect('error' in parsePluginManifest(JSON.stringify({ ...base, mentions: { title: 'x' } }))).toBe(true) // no server
        expect(pluginRelativePath('./a/b.js')).toBe('a/b.js')
    })

    test('mentions.trigger: @ when absent, one of the free characters, never one an agent or the app already uses', () => {
        const base = { id: 'abc', name: 'A', version: '1.0.0', server: 'server.js' }
        const read = (trigger: unknown) => parsePluginManifest(JSON.stringify({ ...base, mentions: { title: 'T', trigger } }))
        for (const trigger of PLUGIN_MENTION_TRIGGERS) expect(read(trigger)).toMatchObject({ manifest: { mentions: { title: 'T', trigger } } })
        expect(read('@')).toMatchObject({ manifest: { mentions: { trigger: '@' } } })
        expect(read(null)).toMatchObject({ manifest: { mentions: { trigger: '@' } } })
        const taken: Record<string, string> = {
            '/': 'commands and skills in Claude Code, Codex and agy',
            '!': 'shell mode in Claude Code, Codex and agy',
            '?': 'the shortcut help in Claude Code, Codex and agy',
            $: 'Codex skills',
            ':': 'emoji shortcodes in Claude Code',
            '#': 'pull request numbers and Markdown headings'
        }
        for (const [trigger, reason] of Object.entries(taken)) {
            expect(read(trigger)).toEqual({ error: `"mentions.trigger" "${trigger}" is taken: ${reason}. Use one of & % + = ^ ; |, or leave "trigger" out for the @ menu` })
        }
        for (const trigger of ['', '&&', 'a', 7, '한']) expect('error' in read(trigger)).toBe(true)
        expect(pluginMentionTriggerError('a')).toBe('"mentions.trigger" "a" is not one the app opens a menu for. Use one of & % + = ^ ; |, or leave "trigger" out for the @ menu')
        expect(pluginMentionTriggerError('&&')).toBe('"mentions.trigger" must be one character. Use one of & % + = ^ ; |, or leave "trigger" out for the @ menu')
    })

    test('ids, names and versions', () => {
        for (const id of ['A', 'a', '-a', 'a_b', 'a'.repeat(41), 7]) expect('error' in parsePluginManifest(JSON.stringify({ id, name: 'A', version: '1' }))).toBe(true)
        expect('error' in parsePluginManifest(JSON.stringify({ id: 'ok', version: '1' }))).toBe(true)
        expect('error' in parsePluginManifest('{ not json')).toBe(true)
        expect('error' in parsePluginManifest('[]')).toBe(true)
        const read = parsePluginManifest(JSON.stringify({ id: 'ok-1', name: '  Two\nlines ', version: '1' }))
        expect('manifest' in read && read.manifest.name).toBe('Two lines')
    })

    test('network: https origins, http only on this machine, nothing a CSP cannot hold', () => {
        expect(pluginNetworkOrigin('api.todoist.com')).toBe('https://api.todoist.com')
        expect(pluginNetworkOrigin('https://api.example.com:8443')).toBe('https://api.example.com:8443')
        expect(pluginNetworkOrigin('http://127.0.0.1:4567')).toBe('http://127.0.0.1:4567')
        expect(pluginNetworkOrigin('http://localhost')).toBe('http://localhost')
        for (const bad of ['http://example.com', 'https://a.com/path', '*.example.com', 'https://a.com?x', "https://a.com';", 'ftp://a.com', 'https://u:p@a.com', 'wss://a.com']) {
            expect(pluginNetworkOrigin(bad)).toBeNull()
        }
        const read = parsePluginManifest(JSON.stringify({ id: 'ok', name: 'A', version: '1', network: ['a.com', 'https://a.com'] }))
        expect('manifest' in read && read.manifest.network).toEqual(['https://a.com'])
    })

    test('the app version range', () => {
        expect(versionSatisfies('1.40.0', '>=1.40.0')).toBe(true)
        expect(versionSatisfies('1.39.9', '>=1.40.0')).toBe(false)
        expect(versionSatisfies('1.45.2', '^1.40.0')).toBe(true)
        expect(versionSatisfies('2.0.0', '^1.40.0')).toBe(false)
        expect(versionSatisfies('0.4.9', '^0.4.1')).toBe(true)
        expect(versionSatisfies('0.5.0', '^0.4.1')).toBe(false)
        expect(versionSatisfies('1.40.0', '1.40.0')).toBe(true)
        expect(versionSatisfies('1.40.1', '1.40.0')).toBe(false)
        expect('error' in parsePluginManifest(JSON.stringify({ id: 'ok', name: 'A', version: '1', requires: { climanager: '~1.0' } }))).toBe(true)
    })

    test('the GitHub spec', () => {
        expect(parseGithubSpec('acme/tool')).toEqual({ repo: 'acme/tool', ref: null })
        expect(parseGithubSpec('acme/tool@0f3c1d2')).toEqual({ repo: 'acme/tool', ref: '0f3c1d2' })
        expect(parseGithubSpec('github:acme/tool@v1.2.0')).toEqual({ repo: 'acme/tool', ref: 'v1.2.0' })
        expect(parseGithubSpec('https://github.com/acme/tool.git')).toEqual({ repo: 'acme/tool', ref: null })
        expect(parseGithubSpec('https://github.com/acme/tool/tree/dev')).toEqual({ repo: 'acme/tool', ref: 'dev' })
        // review 11-29 P-2: any GitHub link a person copies
        const links: Array<[string, { repo: string; ref: string | null }]> = [
            ['https://github.com/acme/tool', { repo: 'acme/tool', ref: null }],
            ['https://github.com/acme/tool/', { repo: 'acme/tool', ref: null }],
            ['github.com/acme/tool', { repo: 'acme/tool', ref: null }],
            ['www.github.com/acme/tool?tab=readme-ov-file#install', { repo: 'acme/tool', ref: null }],
            ['  https://github.com/acme/tool.git  ', { repo: 'acme/tool', ref: null }],
            ['git@github.com:acme/tool.git', { repo: 'acme/tool', ref: null }],
            ['ssh://git@github.com/acme/tool.git', { repo: 'acme/tool', ref: null }],
            ['https://github.com/acme/tool/tree/feature/panel', { repo: 'acme/tool', ref: 'feature/panel' }],
            ['https://github.com/acme/tool/commit/0f3c1d2e9a', { repo: 'acme/tool', ref: '0f3c1d2e9a' }],
            ['https://github.com/acme/tool/releases/tag/v1.2.0', { repo: 'acme/tool', ref: 'v1.2.0' }],
            ['https://github.com/acme/tool/blob/main/README.md', { repo: 'acme/tool', ref: 'main' }],
            ['https://github.com/acme/tool/issues/12', { repo: 'acme/tool', ref: null }],
            ['https://github.com/acme/tool/pulls', { repo: 'acme/tool', ref: null }]
        ]
        for (const [link, spec] of links) expect(parseGithubSpec(link), link).toEqual(spec)
        for (const bad of ['https://github.com/acme', 'https://github.com/', 'https://gitlab.com/acme/tool', 'https://github.com.evil.io/acme/tool', 'git@evil.com:acme/tool.git']) expect(parseGithubSpec(bad), bad).toBeNull()
        for (const bad of ['acme', 'acme/../x', '../acme/x', 'acme/x@-rf', 'acme/x@a..b', 'acme/x y', 'https://evil.com/acme/x', 7]) expect(parseGithubSpec(bad)).toBeNull()
    })
})

test.describe('T218 server process', () => {
    test('calls answer, errors come back as errors, a slow call times out, stderr is the log', async () => {
        const exits: string[] = []
        const server = new PluginServer(path.join(FIXTURE, 'server.js'), FIXTURE, { ...process.env, CLIMANAGER_PLUGIN_ID: 'hello-todos' }, (why) => exits.push(why))
        server.start()
        try {
            expect(await server.call('echo', { a: 1 }, 5000)).toEqual({ a: 1 })
            await expect(server.call('fail', null, 5000)).rejects.toThrow('this method always fails')
            await expect(server.call('slow', null, 200)).rejects.toThrow('did not answer')
            expect(await server.call('whoami', null, 5000)).toMatchObject({ id: 'hello-todos' })
            await until(() => server.log.includes('hello-todos server started'))
        } finally {
            server.stop()
        }
        await new Promise((resolve) => setTimeout(resolve, 200))
        // a stop on purpose is not an exit to restart from
        expect(exits).toEqual([])
    })

    test('an exit it did not ask for is reported, and waiting calls fail', async () => {
        const exits: string[] = []
        const server = new PluginServer(path.join(FIXTURE, 'server.js'), FIXTURE, process.env, (why) => exits.push(why))
        server.start()
        await expect(server.call('crash', null, 5000)).rejects.toThrow('exited with code 3')
        await until(() => exits.length === 1)
        expect(exits).toEqual(['exited with code 3'])
        expect(server.running).toBe(false)
        expect(server.log.at(-1)).toBe('[app] exited with code 3')
    })

    test('stop now kills at once — a server that ignores SIGTERM does not outlive the app', async () => {
        const root = copyPlugin(path.join(tmp(), 'stubborn'))
        fs.appendFileSync(path.join(root, 'server.js'), "\nprocess.on('SIGTERM', () => console.error('ignoring SIGTERM'))\nsetInterval(() => undefined, 1000)\n")
        const server = new PluginServer(path.join(root, 'server.js'), root, process.env, () => undefined)
        server.start()
        expect(await server.call('echo', 1, 5000)).toBe(1)
        const alive = (): boolean => execFileSync('ps', ['-A', '-o', 'command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).includes(path.join(root, 'server.js'))
        expect(alive()).toBe(true)
        server.stop(true)
        await until(() => !alive(), 3000)
    })

    test('the restart budget: three restarts a minute, the fourth exit is refused; old exits are forgotten', () => {
        let now = 0
        const budget = new RestartBudget(3, 60_000, () => now)
        expect([budget.allowRestart(), budget.allowRestart(), budget.allowRestart()]).toEqual([true, true, true])
        now = 59_000
        expect(budget.allowRestart()).toBe(false)
        const later = new RestartBudget(3, 60_000, () => now)
        now = 0
        later.allowRestart()
        later.allowRestart()
        later.allowRestart()
        now = 60_001
        expect(later.allowRestart()).toBe(true) // the three are older than a minute
    })
})

test.describe('T218 install', () => {
    test('a folder: shown first, kept in place on approve, its warnings', async () => {
        const root = tmp()
        const folder = copyPlugin(path.join(root, 'mine'))
        const installer = new PluginInstaller({ pluginsRoot: path.join(root, 'plugins'), stagingRoot: path.join(root, 'staging') })
        const result = await installer.previewFolder(folder, [])
        expect(result.status).toBe('ok')
        if (result.status !== 'ok') return
        const { preview } = result
        expect(preview.files.map((file) => file.path)).toEqual(['climanager-plugin.json', 'panel/index.html', 'panel/panel.css', 'panel/panel.js', 'server.js'])
        expect(preview.warnings.some((line) => line.includes('Runs server.js as a program'))).toBe(true)
        expect(preview.warnings.some((line) => line.includes('Used where it is'))).toBe(true)
        const approved = await installer.approve(preview.token)
        expect('record' in approved && approved.record).toMatchObject({ id: 'hello-todos', dir: fs.realpathSync(folder), source: { kind: 'folder' }, enabled: true })
        // the token is spent
        expect('error' in (await installer.approve(preview.token))).toBe(true)
        // the same id twice
        const again = await installer.previewFolder(folder, [{ id: 'hello-todos', dir: folder, enabled: true, installedAt: 0, source: { kind: 'folder', path: folder } }])
        expect(again).toEqual({ status: 'refused', message: 'A plugin with the id "hello-todos" is already installed' })
        expect((await installer.previewFolder(path.join(root, 'nope'), [])).status).toBe('refused')
        expect((await installer.previewFolder(root, [])).status).toBe('refused') // no manifest
        // a bundler's node_modules (here 5,100 files, past the file cap) is named, not counted
        const bundled = copyPlugin(path.join(root, 'bundled'), (m) => (m.id = 'bundled'))
        const modules = path.join(bundled, 'node_modules', 'big')
        fs.mkdirSync(modules, { recursive: true })
        for (let i = 0; i < 5100; i++) fs.writeFileSync(path.join(modules, `f${i}.js`), '')
        const big = await installer.previewFolder(bundled, [])
        expect(big.status).toBe('ok')
        if (big.status === 'ok') {
            expect(big.preview.files).toHaveLength(5)
            expect(big.preview.warnings).toContain('Ships node_modules/ — not listed below.')
        }
    })

    test('the manifest is a plain file of the folder, of a bounded size', async () => {
        const root = tmp()
        const remotes = path.join(root, 'remotes')
        const { dir: repo } = makeRepo(remotes)
        const elsewhere = path.join(root, 'elsewhere.json')
        fs.copyFileSync(path.join(FIXTURE, 'climanager-plugin.json'), elsewhere)
        const stagingRoot = path.join(root, 'staging')
        const installer = new PluginInstaller({ pluginsRoot: path.join(root, 'plugins'), stagingRoot, cloneUrl: (name) => path.join(remotes, name) })
        const plain = { status: 'refused', message: "climanager-plugin.json must be a plain file in the plugin's folder" }

        const folder = copyPlugin(path.join(root, 'mine'))
        const manifest = path.join(folder, 'climanager-plugin.json')
        fs.rmSync(manifest)
        fs.symlinkSync(elsewhere, manifest)
        expect(await installer.previewFolder(folder, [])).toEqual(plain)
        fs.rmSync(manifest)
        fs.symlinkSync('server.js', manifest)
        expect(await installer.previewFolder(folder, [])).toEqual(plain)
        fs.rmSync(manifest)
        execFileSync('mkfifo', [manifest])
        expect(await installer.previewFolder(folder, [])).toEqual(plain)
        fs.rmSync(manifest)
        fs.writeFileSync(manifest, fs.readFileSync(elsewhere, 'utf8') + ' '.repeat(256 * 1024))
        expect(await installer.previewFolder(folder, [])).toEqual({ status: 'refused', message: 'climanager-plugin.json is larger than 256 KB' })

        fs.rmSync(path.join(repo, 'climanager-plugin.json'))
        fs.symlinkSync(elsewhere, path.join(repo, 'climanager-plugin.json'))
        git(repo, 'add', '-A')
        git(repo, 'commit', '-q', '-m', 'second')
        expect(await installer.previewGithub('acme/hello-todos', [])).toEqual(plain)
        expect(fs.readdirSync(stagingRoot)).toEqual([])
    })

    test('GitHub: cloned, pinned to a commit, copied without .git; an update shows the diff; cancel and failure leave nothing', async () => {
        const root = tmp()
        const remotes = path.join(root, 'remotes')
        const { dir: repo, first } = makeRepo(remotes)
        const pluginsRoot = path.join(root, 'plugins')
        const stagingRoot = path.join(root, 'staging')
        const installer = new PluginInstaller({ pluginsRoot, stagingRoot, cloneUrl: (name) => path.join(remotes, name) })

        const cancelled = await installer.previewGithub('acme/hello-todos', [])
        expect(cancelled.status).toBe('ok')
        if (cancelled.status !== 'ok') return
        await installer.cancel(cancelled.preview.token)
        expect(fs.readdirSync(stagingRoot)).toEqual([])

        const result = await installer.previewGithub(`acme/hello-todos@${first.slice(0, 7)}`, [])
        expect(result.status).toBe('ok')
        if (result.status !== 'ok') return
        expect(result.preview.source).toEqual({ kind: 'github', repo: 'acme/hello-todos', commit: first })
        expect(result.preview.warnings.some((line) => line.includes(`Pinned to commit ${first.slice(0, 12)}`))).toBe(true)
        const approved = await installer.approve(result.preview.token)
        if (!('record' in approved)) throw new Error(approved.error)
        expect(approved.record.dir).toBe(path.join(pluginsRoot, 'hello-todos', first))
        expect(fs.existsSync(path.join(approved.record.dir, '.git'))).toBe(false)
        expect(fs.existsSync(path.join(approved.record.dir, 'server.js'))).toBe(true)
        expect(fs.readdirSync(stagingRoot)).toEqual([])

        // nothing new: up to date
        expect(await installer.previewGithub(null, [approved.record], approved.record)).toEqual({ status: 'up_to_date', commit: first })

        // a new commit: the diff from the pinned one
        fs.appendFileSync(path.join(repo, 'server.js'), '\n// second\n')
        git(repo, 'commit', '-qam', 'second')
        const second = git(repo, 'rev-parse', 'HEAD').trim()
        const update = await installer.previewGithub(null, [approved.record], approved.record)
        expect(update.status).toBe('ok')
        if (update.status !== 'ok') return
        expect(update.preview.kind).toBe('update')
        expect(update.preview.previousCommit).toBe(first)
        expect(update.preview.source).toEqual({ kind: 'github', repo: 'acme/hello-todos', commit: second })
        expect(update.preview.diff).toContain('+// second')
        const updated = await installer.approve(update.preview.token)
        if (!('record' in updated)) throw new Error(updated.error)
        await installer.removeRevisions('hello-todos', updated.record.dir)
        expect(fs.readdirSync(path.join(pluginsRoot, 'hello-todos'))).toEqual([second])

        // failures throw the candidate away
        expect((await installer.previewGithub('acme/missing', [])).status).toBe('refused')
        expect((await installer.previewGithub('acme/hello-todos@nope-branch', [])).status).toBe('refused')
        expect(await installer.previewGithub('acme/hello-todos', [approved.record])).toEqual({ status: 'refused', message: 'A plugin with the id "hello-todos" is already installed' })
        expect(fs.readdirSync(stagingRoot)).toEqual([])
        // an update whose commit changed the id is refused
        makeRepo(remotes, 'acme/renamed', (m) => (m.id = 'other-id'))
        const renamed = { ...approved.record, source: { kind: 'github' as const, repo: 'acme/renamed', commit: first } }
        expect(await installer.previewGithub(null, [renamed], renamed)).toEqual({ status: 'refused', message: 'The new commit\'s id is "other-id", not "hello-todos"' })
    })

    test('the warnings name a declared network', () => {
        const read = parsePluginManifest(JSON.stringify({ id: 'net', name: 'N', version: '1', server: 's.js', network: ['api.todoist.com'] }))
        if (!('manifest' in read)) throw new Error('bad')
        const warnings = installWarnings(read.manifest, { kind: 'github', repo: 'a/b', commit: 'f'.repeat(40) })
        expect(warnings).toContain('Says its data goes to: https://api.todoist.com. Its panel may connect there.')
    })
})

test.describe('T218 manager', () => {
    function manager(root: string, store = new MemoryStore()) {
        const changes: number[] = []
        const installer = new PluginInstaller({ pluginsRoot: path.join(root, 'plugins'), stagingRoot: path.join(root, 'staging') })
        const m = new PluginManager({ store, installer, appVersion: '1.40.0', dataRoot: path.join(root, 'data'), onChange: () => changes.push(1) })
        return { m, store, changes }
    }

    async function installFolder(m: PluginManager, folder: string): Promise<void> {
        const preview = await m.previewFolder(folder)
        if (preview.status !== 'ok') throw new Error(JSON.stringify(preview))
        expect(await m.approve(preview.preview.token)).toEqual({ status: 'ok' })
    }

    test('usage follows install order and both switches', async () => {
        const root = tmp()
        const { m } = manager(root)
        try {
            await m.start()
            for (const id of ['ordinary', 'first', 'second']) {
                await installFolder(m, copyPlugin(path.join(root, id), manifest => {
                    manifest.id = id
                    if (id !== 'ordinary') manifest.usage = { title: id }
                }))
            }
            expect(m.usageProvider()).toBeNull()
            await m.setGlobal(true)
            expect(m.usageProvider()?.id).toBe('first')
            await m.setEnabled('first', false)
            expect(m.usageProvider()?.id).toBe('second')
            await m.setEnabled('first', true)
            expect(m.usageProvider()?.id).toBe('first')
            await m.setGlobal(false)
            expect(m.usageProvider()).toBeNull()
        } finally {
            m.stopAll(true)
            fs.rmSync(root, { force: true, recursive: true })
        }
    })

    test('global switch off: installed, but nothing runs and the menu asks no one', async () => {
        const root = tmp()
        const { m, store } = manager(root)
        await m.start()
        await installFolder(m, copyPlugin(path.join(root, 'a')))
        const overview = await m.overview()
        expect(overview.enabled).toBe(false)
        expect(overview.plugins.map((p) => [p.id, p.state])).toEqual([['hello-todos', 'off']])
        expect(await m.mentions('', null)).toEqual([])
        expect(await m.call('hello-todos', 'todos.list', null)).toEqual({ ok: false, error: "the plugin's server is not running" })
        expect(await m.openPanel('hello-todos')).toEqual({ status: 'refused', message: 'The plugin is off' })
        expect((store.get(PLUGINS_STORE_KEY) as { list: unknown[] }).list).toHaveLength(1)
        m.stopAll()
    })

    test('on: @ groups in install order, a slow plugin is skipped, a panel call reaches only its running plugin', async () => {
        const root = tmp()
        const { m } = manager(root)
        await m.start()
        await installFolder(m, copyPlugin(path.join(root, 'a')))
        // a second plugin whose search never answers in time
        const slow = copyPlugin(path.join(root, 'b'), (manifest) => {
            manifest.id = 'slow-one'
            manifest.mentions = { title: 'Slow' }
        })
        fs.writeFileSync(
            path.join(slow, 'server.js'),
            fs.readFileSync(path.join(slow, 'server.js'), 'utf8').replace("'mentions.search': ({ query }) =>", `'mentions.search': () => new Promise((resolve) => setTimeout(() => resolve([{ label: 'late' }]), ${PLUGIN_MENTION_TIMEOUT_MS + 1500})), unused: ({ query }) =>`)
        )
        await installFolder(m, slow)
        // a third, later in the list, that answers
        await installFolder(m, copyPlugin(path.join(root, 'c'), (manifest) => {
            manifest.id = 'third'
            manifest.mentions = { title: 'Third' }
        }))
        await m.setGlobal(true)
        const started = Date.now()
        const groups = await m.mentions('re', { id: 's1', name: 'S', cwd: root })
        expect(Date.now() - started).toBeLessThan(PLUGIN_MENTION_TIMEOUT_MS + 1000)
        expect(groups.map((group) => [group.pluginId, group.title, group.items.map((item) => item.text)])).toEqual([
            ['hello-todos', 'Todos', ['[todo t1] Write the release notes', '[todo t2] Review the plugin PR']],
            ['third', 'Third', ['[todo t1] Write the release notes', '[todo t2] Review the plugin PR']]
        ])
        expect(await m.call('hello-todos', 'todos.list', null)).toMatchObject({ ok: true })
        expect(await m.call('hello-todos', 'fail', null)).toEqual({ ok: false, error: 'this method always fails' })
        expect(await m.call('hello-todos', 'bad name!', null)).toEqual({ ok: false, error: 'method must be a plain name' })
        expect(await m.call('nobody', 'todos.list', null)).toEqual({ ok: false, error: "the plugin's server is not running" })
        const whoami = await m.call('hello-todos', 'whoami', null)
        expect(whoami.ok && whoami.result).toMatchObject({ id: 'hello-todos', data: path.join(root, 'data', 'hello-todos') })
        // off again: every process stops
        await m.setGlobal(false)
        expect(await m.call('hello-todos', 'todos.list', null)).toMatchObject({ ok: false })
        m.stopAll()
    })

    test('a plugin that answers with an error of any shape is left out alone; the others keep their rows', async () => {
        const root = tmp()
        const { m } = manager(root)
        await m.start()
        const odd: unknown[] = [{ toString: 1, valueOf: 1 }, [{ toString: null, valueOf: null }], { message: { a: 1 } }, 7, 'text']
        for (const [i, error] of odd.entries()) {
            const folder = copyPlugin(path.join(root, `odd${i}`), (manifest) => {
                manifest.id = `odd-${i}`
            })
            fs.writeFileSync(
                path.join(folder, 'server.js'),
                `require('readline').createInterface({ input: process.stdin }).on('line', (line) => process.stdout.write(JSON.stringify({ id: JSON.parse(line).id, error: ${JSON.stringify(error)} }) + '\\n'))`
            )
            await installFolder(m, folder)
        }
        await installFolder(m, copyPlugin(path.join(root, 'good')))
        await m.setGlobal(true)
        try {
            expect((await m.mentions('re', null)).map((group) => group.pluginId)).toEqual(['hello-todos'])
            for (const i of odd.keys()) expect(await m.call(`odd-${i}`, 'any', null)).toMatchObject({ ok: false, error: expect.any(String) })
        } finally {
            m.stopAll(true)
        }
    })

    test('a plugin with its own trigger answers only that menu; the triggers list names it once while it is on', async () => {
        const root = tmp()
        const { m } = manager(root)
        await m.start()
        await installFolder(m, copyPlugin(path.join(root, 'a')))
        for (const id of ['amp-one', 'amp-two']) {
            await installFolder(m, copyPlugin(path.join(root, id), (manifest) => {
                manifest.id = id
                manifest.mentions = { title: id, trigger: '&' }
            }))
        }
        expect(m.mentionTriggers()).toEqual([])
        await m.setGlobal(true)
        expect(m.mentionTriggers()).toEqual(['&'])
        expect((await m.mentions('re', null)).map((group) => group.pluginId)).toEqual(['hello-todos'])
        expect((await m.mentions('re', null, '&')).map((group) => group.pluginId)).toEqual(['amp-one', 'amp-two'])
        expect(await m.mentions('re', null, '^')).toEqual([])
        expect((await m.overview()).plugins.map((plugin) => plugin.mentions?.trigger)).toEqual(['@', '&', '&'])
        await m.setEnabled('amp-one', false)
        await m.setEnabled('amp-two', false)
        expect(m.mentionTriggers()).toEqual([])
        m.stopAll()
    })

    test('a crash restarts it; past three restarts a minute it is turned off with the reason and the log', async () => {
        const root = tmp()
        const { m, store } = manager(root)
        await m.start()
        await installFolder(m, copyPlugin(path.join(root, 'a')))
        await m.setGlobal(true)
        for (let crash = 1; crash <= 4; crash++) {
            await until(async () => (await m.call('hello-todos', 'echo', crash)).ok)
            void m.call('hello-todos', 'crash', null)
            if (crash < 4) await until(async () => !(await m.call('hello-todos', 'echo', 0)).ok, 3000).catch(() => undefined)
        }
        await until(async () => (await m.overview()).plugins[0].state === 'crashed')
        const status = (await m.overview()).plugins[0]
        expect(status.enabled).toBe(false)
        expect(status.reason).toContain('stopped 4 times within a minute')
        expect(status.log).toContain('[app] exited with code 3')
        expect((store.get(PLUGINS_STORE_KEY) as { list: { enabled: boolean }[] }).list[0].enabled).toBe(false)
        // turning it on starts the count over
        await m.setEnabled('hello-todos', true)
        await until(async () => (await m.call('hello-todos', 'echo', 1)).ok)
        expect((await m.overview()).plugins[0].state).toBe('running')
        m.stopAll()
    })

    test('a server that cannot come up again (its folder went) is turned off with the reason, not left as running', async () => {
        const root = tmp()
        const { m, store } = manager(root)
        await m.start()
        const folder = copyPlugin(path.join(root, 'a'))
        await installFolder(m, folder)
        await m.setGlobal(true)
        await until(async () => (await m.call('hello-todos', 'echo', 1)).ok)
        fs.rmSync(folder, { recursive: true })
        void m.call('hello-todos', 'crash', null)
        await until(async () => ['crashed', 'broken'].includes((await m.overview()).plugins[0].state))
        expect((await m.overview()).plugins[0].reason).toBeTruthy()
        expect((await m.call('hello-todos', 'echo', 2)).ok).toBe(false)
        expect((store.get(PLUGINS_STORE_KEY) as { list: { enabled: boolean }[] }).list[0].enabled).toBe(false)
        m.stopAll()
    })

    test('an app too old keeps it off with the reason; a broken folder says so; remove keeps a folder', async () => {
        const root = tmp()
        const { m } = manager(root)
        await m.start()
        const folder = copyPlugin(path.join(root, 'a'), (manifest) => (manifest.requires = { climanager: '>=9.0.0' }))
        await installFolder(m, folder)
        await m.setGlobal(true)
        const status = (await m.overview()).plugins[0]
        expect([status.state, status.reason]).toEqual(['incompatible', 'Needs CLI Manager >=9.0.0; this is 1.40.0'])
        // Restart says why it is still off (fb-1201 r3: it said «ok» and the header button showed nothing)
        expect(await m.restart('hello-todos')).toEqual({ status: 'refused', message: 'Needs CLI Manager >=9.0.0; this is 1.40.0' })
        fs.rmSync(path.join(folder, 'climanager-plugin.json'))
        const broken = await m.restart('hello-todos')
        expect((await m.overview()).plugins[0].state).toBe('broken')
        expect(broken.status).toBe('refused')
        expect(await m.remove('hello-todos')).toEqual({ status: 'ok' })
        expect(fs.existsSync(path.join(folder, 'server.js'))).toBe(true)
        expect((await m.overview()).plugins).toEqual([])
        m.stopAll()
    })

    // review findings (independent review 11-29): process lifecycle races and a refused approve
    const processesOf = (root: string): number =>
        execFileSync('ps', ['-A', '-o', 'command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
            .split('\n')
            .filter((line) => line.includes(path.join(root, 'server.js'))).length

    test('the manifest is held to the same rule each time an installed plugin starts', async () => {
        const root = tmp()
        const { m } = manager(root)
        await m.start()
        const folder = copyPlugin(path.join(root, 'a'))
        await installFolder(m, folder)
        await m.setGlobal(true)
        await until(async () => (await m.overview()).plugins[0].state === 'running')
        const manifest = path.join(folder, 'climanager-plugin.json')
        fs.renameSync(manifest, path.join(root, 'elsewhere.json'))
        fs.symlinkSync(path.join(root, 'elsewhere.json'), manifest)
        expect(await m.restart('hello-todos')).toEqual({ status: 'refused', message: "climanager-plugin.json must be a plain file in the plugin's folder" })
        expect((await m.overview()).plugins[0].state).toBe('broken')
        m.stopAll()
    })

    test('turning an already-running plugin on again leaves one process, not two', async () => {
        const root = tmp()
        const { m } = manager(root)
        await m.start()
        const folder = fs.realpathSync(copyPlugin(path.join(root, 'a')))
        await installFolder(m, folder)
        await m.setGlobal(true)
        await until(async () => (await m.call('hello-todos', 'echo', 1)).ok)
        await m.setEnabled('hello-todos', true)
        await m.setEnabled('hello-todos', true)
        await until(async () => (await m.call('hello-todos', 'echo', 1)).ok)
        await until(() => processesOf(folder) === 1, 4000)
        m.stopAll(true)
        await until(() => processesOf(folder) === 0, 4000)
    })

    test('switching off while switching on starts nothing', async () => {
        const root = tmp()
        const { m } = manager(root)
        await m.start()
        const folders = ['a', 'b', 'c'].map((name) => fs.realpathSync(copyPlugin(path.join(root, name), (manifest) => (manifest.id = `race-${name}`))))
        for (const folder of folders) await installFolder(m, folder)
        const on = m.setGlobal(true)
        const off = m.setGlobal(false)
        await Promise.all([on, off])
        await new Promise((resolve) => setTimeout(resolve, 600))
        expect(folders.map(processesOf)).toEqual([0, 0, 0])
        expect((await m.overview()).enabled).toBe(false)
    })

    test('an approve the manager refuses copies nothing', async () => {
        const root = tmp()
        const remotes = path.join(root, 'remotes')
        const { dir: repo } = makeRepo(remotes)
        const store = new MemoryStore()
        const installer = new PluginInstaller({ pluginsRoot: path.join(root, 'plugins'), stagingRoot: path.join(root, 'staging'), cloneUrl: (name) => path.join(remotes, name) })
        const m = new PluginManager({ store, installer, appVersion: '1.40.0', dataRoot: path.join(root, 'data'), onChange: () => undefined })
        await m.start()
        // two candidates for the same id: the second approve is refused before its copy is made
        const first = await m.previewGithub('acme/hello-todos')
        // the second candidate is another commit, so a copy made before the refusal would be a new folder
        fs.appendFileSync(path.join(repo, 'server.js'), '\n// another commit\n')
        git(repo, 'commit', '-qam', 'another')
        const second = await m.previewGithub('acme/hello-todos')
        if (first.status !== 'ok' || second.status !== 'ok') throw new Error('preview failed')
        expect(await m.approve(first.preview.token)).toEqual({ status: 'ok' })
        const kept = fs.readdirSync(path.join(root, 'plugins', 'hello-todos'))
        expect(await m.approve(second.preview.token)).toEqual({ status: 'refused', message: 'A plugin with the id "hello-todos" is already installed' })
        expect(fs.readdirSync(path.join(root, 'plugins', 'hello-todos'))).toEqual(kept)
        expect(fs.readdirSync(path.join(root, 'staging'))).toEqual([])
        m.stopAll(true)
    })

    test('an incompatible plugin\'s panel does not open', async () => {
        const root = tmp()
        const { m } = manager(root)
        await m.start()
        await installFolder(m, copyPlugin(path.join(root, 'a'), (manifest) => (manifest.requires = { climanager: '>=9.0.0' })))
        await m.setGlobal(true)
        expect(await m.openPanel('hello-todos')).toEqual({ status: 'refused', message: 'Needs CLI Manager >=9.0.0; this is 1.40.0' })
        m.stopAll(true)
    })

    test('readMentionItems keeps labelled rows, one line, at most eight', () => {
        expect(readMentionItems('nope')).toEqual([])
        expect(readMentionItems({ items: [{ label: 'a\nb', text: 'x\ny' }, { nolabel: 1 }, null] })).toEqual([{ id: '0', label: 'a b', detail: null, text: 'x y' }])
        expect(readMentionItems(Array.from({ length: 20 }, (_, i) => ({ label: `l${i}` })))).toHaveLength(8)
    })
})

test.describe('T218 panel scheme', () => {
    test('the policy: sandboxed, its folder, its declared origins only', () => {
        const base = pluginPanelBase('tok')
        expect(base).toBe(`${PLUGIN_ORIGIN}/tok/`)
        const closed = pluginPanelContentSecurityPolicy(base, [])
        expect(closed).toContain(`sandbox ${PLUGIN_PANEL_SANDBOX}`)
        expect(PLUGIN_PANEL_SANDBOX).not.toContain('allow-same-origin')
        expect(closed).toContain("connect-src 'none'")
        expect(closed).toContain(`script-src 'unsafe-inline' 'wasm-unsafe-eval' ${base}`)
        expect(closed).not.toContain("'self'")
        const open = pluginPanelContentSecurityPolicy(base, ['https://api.todoist.com'])
        expect(open).toContain('connect-src https://api.todoist.com')
    })

    test('files of its own folder, with the bridge in front of a page; nothing hidden, nothing outside', async () => {
        const root = fs.realpathSync(copyPlugin(path.join(tmp(), 'p')))
        fs.writeFileSync(path.join(root, '.secret.js'), 'x')
        fs.symlinkSync('/etc/hosts', path.join(root, 'hosts.txt'))
        const tokens = new PluginPanelTokens()
        const token = tokens.mint({ pluginId: 'hello-todos', root, entry: 'panel/index.html', network: [] })
        const base = pluginPanelBase(token.token)
        const page = await servePluginPanel(`${base}panel/index.html`, 'GET', tokens)
        expect(page.status).toBe(200)
        expect(page.headers.get('Content-Security-Policy')).toContain("connect-src 'none'")
        const html = await page.text()
        expect(html.indexOf('<!doctype html>')).toBe(0)
        expect(html).toContain(PLUGIN_PANEL_BRIDGE)
        expect(html.indexOf(PLUGIN_PANEL_BRIDGE)).toBeLessThan(html.indexOf('<title>'))
        const script = await servePluginPanel(`${base}panel/panel.js`, 'GET', tokens)
        await script.body?.cancel()
        expect(script.headers.get('Content-Type')).toContain('text/javascript')
        const manifest = await servePluginPanel(`${base}climanager-plugin.json`, 'GET', tokens)
        await manifest.body?.cancel()
        expect(manifest.status).toBe(200)
        for (const bad of ['.secret.js', 'hosts.txt', '..%2F..%2Fetc%2Fhosts', 'panel/%2E%2E/server.sh', '%E0%A4%A']) {
            expect((await servePluginPanel(`${base}${bad}`, 'GET', tokens)).status).toBe(404)
        }
        expect((await servePluginPanel(`${PLUGIN_ORIGIN}/other/panel/index.html`, 'GET', tokens)).status).toBe(404)
        expect((await servePluginPanel(`${base}panel/index.html`, 'POST', tokens)).status).toBe(405)
        tokens.forget('hello-todos')
        expect((await servePluginPanel(`${base}panel/index.html`, 'GET', tokens)).status).toBe(404)
    })

    test('the bridge is ASCII and holds no closing script tag', () => {
        expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(PLUGIN_PANEL_BRIDGE)).toBe(true)
        expect(PLUGIN_PANEL_BRIDGE.toLowerCase()).not.toContain('</script')
    })
})
