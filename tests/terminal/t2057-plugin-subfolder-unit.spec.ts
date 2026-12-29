import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PluginInstaller, parseGithubSpec, runGit, validPluginPin, type GitRunner } from '../../src/main/plugins/pluginInstall'
import { installedGithubRepos, PLUGIN_MANIFEST_FILE, type PluginPreviewResult } from '../../src/shared/plugins'

const repo = 'example/tools'
const link = 'https://github.com/' + repo + '/tree/'
const subdir = 'plugins/calendar'
let root: string
let dir: string
let installer: PluginInstaller
let commit: string
function git(...args: string[]) {
    return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
        '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: dir, encoding: 'utf8' }).trim()
}
function plugin(folder: string, id: string, version = '1.0.0') {
    mkdirSync(join(dir, folder), { recursive: true })
    writeFileSync(join(dir, folder, PLUGIN_MANIFEST_FILE), JSON.stringify({ id, name: id, version }))
}
function save() {
    git('add', '-A')
    git('commit', '-qm', 'test plugin')
    return git('rev-parse', 'HEAD')
}
function preview(result: PluginPreviewResult) {
    if (result.status !== 'ok') throw Error(result.status === 'refused' ? result.message : result.status)
    return result.preview
}
async function approve(token: string) {
    const result = await installer.approve(token)
    if ('error' in result) throw Error(result.error)
    return result.record
}

test.beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'plugin-tree-'))
    dir = join(root, 'repo.noindex')
    installer = new PluginInstaller({ stagingRoot: join(root, 'stage.noindex'), pluginsRoot: join(root, 'plugins.noindex'), cloneUrl: () => dir })
    mkdirSync(dir)
    git('init', '-qb', 'main')
    plugin('', 'root-plugin')
    plugin(subdir, 'calendar')
    plugin('plugins/notes', 'notes')
    writeFileSync(join(dir, subdir, 'readme'), 'calendar')
    commit = save()
    git('branch', 'feature/tools')
})
test.afterEach(() => rmSync(root, { recursive: true, force: true }))

test('T2057 a tree link resolves a branch containing slashes and previews only that folder', async () => {
    const p = preview(await installer.previewGithub(link + 'feature/tools/' + subdir + '/?tab=readme#top', []))
    expect(p.source).toEqual({ kind: 'github', repo, commit, subdir, tree: git('rev-parse', 'HEAD:' + subdir) })
    expect(p.files.map(file => file.path)).toEqual([PLUGIN_MANIFEST_FILE, 'readme'])
    expect(p.totalBytes).toBe(readFileSync(join(dir, subdir, PLUGIN_MANIFEST_FILE)).length + 8)
    expect(p.warnings.join(' ')).toContain(subdir)
    const record = await approve(p.token)
    expect(readdirSync(record.dir).sort()).toEqual([PLUGIN_MANIFEST_FILE, 'readme'])
    expect(installedGithubRepos([record]).size).toBe(0)
    expect(preview(await installer.previewInstalled(record)).source).toEqual(record.source)
    expect(preview(await installer.previewGithub(link + 'feature/tools', [record])).manifest.id).toBe('root-plugin')
    expect((await installer.previewGithub(repo + '@feature/tools/' + subdir, [])).status).toBe('refused')
})

test('T2057 tags, commits and URL-encoded folder names resolve without guessing a different ref', async () => {
    plugin('more/두 번째', 'more')
    const next = save()
    git('tag', 'release/v1')
    for (const ref of ['release/v1', next, next.slice(0, 10)]) {
        const p = preview(await installer.previewGithub(link + ref + '/more/' + encodeURIComponent('두 번째'), []))
        expect(p.source).toMatchObject({ commit: next, subdir: 'more/두 번째' })
        await installer.cancel(p.token)
    }
    git('tag', 'feature')
    expect(await installer.previewGithub(link + 'feature/tools/' + subdir, [])).toMatchObject({ status: 'refused', message: expect.stringMatching(/ref and folder/i) })
    expect(await installer.previewGithub(link + 'unknown/' + subdir, [])).toMatchObject({ status: 'refused', message: expect.stringMatching(/ref and folder/i) })
})

test('T2057 a pinned folder matches the id and commit even when the branch has moved', async () => {
    const pin = { id: 'calendar', repo, commit, subdir }
    plugin(subdir, 'calendar', '2.0.0')
    save()
    const p = preview(await installer.previewPinned(pin, []))
    expect(p.manifest.version).toBe('1.0.0')
    expect(p.source).toMatchObject({ commit, subdir })
    await installer.cancel(p.token)
    const tree = git('rev-parse', commit + '^{tree}')
    expect((await installer.previewPinned({ ...pin, commit: tree }, [])).status).toBe('refused')
    expect(await installer.previewPinned({ ...pin, subdir: 'plugins/notes' }, [])).toMatchObject({ status: 'refused', message: expect.stringMatching(/id/) })
    expect(readdirSync(join(root, 'stage.noindex'))).toEqual([])
})

test('T2057 siblings update independently and a folder keeps its pin while unchanged', async () => {
    const calendar = await approve(preview(await installer.previewGithub(link + 'main/' + subdir, [])).token)
    const notes = await approve(preview(await installer.previewGithub(link + 'main/plugins/notes', [calendar])).token)
    plugin('plugins/notes', 'notes', '2.0.0')
    writeFileSync(join(dir, 'outside'), 'other change')
    const next = save()
    const records = [calendar, notes]
    expect(await installer.previewGithub(null, records, calendar)).toMatchObject({ status: 'up_to_date', commit })
    const update = preview(await installer.previewGithub(null, records, notes))
    expect(update.source).toMatchObject({ commit: next, subdir: 'plugins/notes' })
    expect(update.diff).toContain('2.0.0')
    expect(update.diff).not.toContain('outside')
    const revised = await approve(update.token)
    await installer.removeRevisions(notes.id, revised.dir)
    expect(existsSync(notes.dir)).toBe(false)
    expect(existsSync(revised.dir)).toBe(true)
    await installer.removeRevisions(notes.id, null)
    expect(readFileSync(join(calendar.dir, 'readme'), 'utf8')).toBe('calendar')
})

test('T2057 invalid folder names do not become repository installs', async () => {
    for (const bad of ['', '/calendar', '../calendar', 'plugins/../calendar', 'plugins//calendar', '.git', 'plugins\\calendar', 'C:/calendar', null, 7]) {
        expect(validPluginPin({ id: 'calendar', repo, commit, subdir: bad }), String(bad)).toBe(false)
    }
    for (const tail of ['/calendar', '%2Fcalendar', '%2E%2E/calendar', 'a/../calendar', 'a//calendar', 'a/%5Ccalendar', '.git', '%FF']) {
        expect(parseGithubSpec(link + 'main/' + tail), tail).toBeNull()
    }
    expect(await installer.previewGithub(link + 'main/missing', [])).toMatchObject({ status: 'refused', message: expect.stringMatching(/no such folder/i) })
    expect(await installer.previewGithub(link + 'main/plugins', [])).toMatchObject({ status: 'refused', message: expect.stringContaining(PLUGIN_MANIFEST_FILE) })
})

test('T2057 a plugin folder keeps its own links and refuses links outside it', async () => {
    symlinkSync('readme', join(dir, subdir, 'local'))
    symlinkSync(subdir, join(dir, 'shortcut'))
    save()
    const item = await approve(preview(await installer.previewGithub(link + 'main/' + subdir, [])).token)
    expect(readFileSync(join(item.dir, 'local'), 'utf8')).toBe('calendar')
    expect((await installer.previewGithub(link + 'main/shortcut', [])).status).toBe('refused')
    symlinkSync('/not-in-the-plugin', join(dir, subdir, 'absolute'))
    save()
    expect(await installer.previewGithub(link + 'main/' + subdir, [])).toMatchObject({ status: 'refused', message: expect.stringMatching(/symbolic link/i) })
    rmSync(join(dir, subdir, 'absolute'))
    mkdirSync(join(dir, subdir, 'node_modules'))
    symlinkSync('../../notes', join(dir, subdir, 'node_modules', 'other'))
    save()
    expect(await installer.previewGithub(link + 'main/' + subdir, [])).toMatchObject({ status: 'refused', message: expect.stringMatching(/symbolic link/i) })
    expect(readdirSync(join(root, 'stage.noindex'))).toEqual([])
})

// The parser's public answers for repository links accepted by the root installer.
const rootLinks: [string, string | null][] = [
    ['o/r', null], ['o/r.git', null], ['github:o/r', null], ['o/r@feature/x', 'feature/x'],
    ['https://github.com/o/r', null], ['https://github.com/o/r/', null], ['https://github.com/o/r//', null],
    ['https://github.com//o/r', null], ['https://github.com/o//r', null], ['github.com/o/r/wiki//x', null],
    ['github.com/o/r/issues//', null], ['github.com/o/r/tree', null], ['github.com/o/r/tree/', null],
    ['github.com/o/r/tree/main//', 'main'], ['github.com/o/r/tree/refs/heads/main', 'refs/heads/main'],
    ['github.com/o/r.git/tree/feature/tools', 'feature/tools'], ['github.com/o/r/commit/abc1234', 'abc1234'],
    ['github.com/o/r/blob/main/README.md', 'main'], ['github.com/o/r/releases/tag/v1', 'v1'],
    ['github.com/o/r/releases', null], ['github.com/o/r/pull/3/files', null], ['github.com/o/r?tab=readme#about', null],
    ['git@github.com:/o/r.git', null], ['git@github.com:o/r.git', null], ['ssh://git@github.com/o/r.git', null]
]

test('T2057 repository address table', () => {
    for (const [input, ref] of rootLinks) expect.soft(parseGithubSpec(input), input).toEqual({ repo: 'o/r', ref })
})

test('T2057 a complete branch name takes precedence over a tag or a shorter interpretation', async () => {
    git('tag', 'feature')
    git('tag', 'v1')
    plugin('', 'root-plugin', '2.0.0')
    const next = save()
    git('branch', 'v1')
    expect(preview(await installer.previewGithub(link + 'v1', [])).source).toEqual({ kind: 'github', repo, commit: next })
    expect(preview(await installer.previewGithub(link + 'feature/tools', [])).source).toEqual({ kind: 'github', repo, commit })
    expect((await installer.previewGithub(link + 'v1/' + subdir, [])).status).toBe('refused')
})

test('T2057 explicit branch and tag namespaces only match their own kind', async () => {
    git('tag', 'release')
    plugin(subdir, 'calendar', '2.0.0')
    const next = save()
    git('branch', 'release')
    for (const [name, expected] of [['heads', next], ['tags', commit]]) {
        const ref = 'refs/' + name + '/release'
        expect(preview(await installer.previewGithub(link + ref, [])).source).toEqual({ kind: 'github', repo, commit: expected })
        expect(preview(await installer.previewGithub(link + ref + '/' + subdir, [])).source).toMatchObject({ subdir, commit: expected })
    }
    expect((await installer.previewGithub(link + 'refs/tags/main/' + subdir, [])).status).toBe('refused')
})

test('T2057 a named ref wins before looking for a short commit id', async () => {
    const name = commit.slice(0, 8)
    plugin(subdir, 'calendar', '2.0.0')
    const next = save()
    git('branch', name)
    expect(preview(await installer.previewGithub(link + name + '/' + subdir, [])).source).toMatchObject({ subdir, commit: next })
})

test('T2057 only commits count when resolving an abbreviated commit id', async () => {
    const blob = git('rev-parse', 'HEAD:' + PLUGIN_MANIFEST_FILE)
    const short = commit.slice(0, 8)
    const runner: GitRunner = (...args) => args[0].includes('--disambiguate=' + short)
        ? Promise.resolve([blob, commit].join('\n')) : runGit(...args)
    const reader = new PluginInstaller({ stagingRoot: join(root, 'stage.noindex'), pluginsRoot: join(root, 'plugins.noindex'), cloneUrl: () => dir, git: runner })
    expect(preview(await reader.previewGithub(link + short + '/' + subdir, [])).source).toMatchObject({ subdir, commit })
})

test('T2057 a folder checkout applies repository attributes before counting and copying files', async () => {
    writeFileSync(join(dir, '.gitattributes'), '*.asset filter=demo\n*.txt text eol=crlf\n')
    writeFileSync(join(dir, subdir, 'a.asset'), 'pointer\n')
    writeFileSync(join(dir, subdir, 'a.txt'), 'one\ntwo\n')
    save()
    const config = join(root, 'global')
    writeFileSync(config, '[filter "demo"]\n\tsmudge = sed s/pointer/expanded-data/\n')
    const previous = process.env.GIT_CONFIG_GLOBAL
    process.env.GIT_CONFIG_GLOBAL = config
    try {
        const p = preview(await installer.previewGithub(link + 'main/' + subdir, []))
        const whole = await approve(preview(await installer.previewGithub(repo, [])).token)
        const folder = await approve(p.token)
        for (const [name, text] of [['a.asset', 'expanded-data\n'], ['a.txt', 'one\r\ntwo\r\n']]) {
            expect(readFileSync(join(whole.dir, subdir, name), 'utf8')).toBe(text)
            expect(readFileSync(join(folder.dir, name), 'utf8')).toBe(text)
            expect(p.files).toContainEqual({ path: name, size: Buffer.byteLength(text) })
        }
        expect(readdirSync(folder.dir)).not.toContain('.gitattributes')
    } finally {
        if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL
        else process.env.GIT_CONFIG_GLOBAL = previous
    }
})

test('T2057 links to the folder itself and future files stay relative in the installed copy', async () => {
    mkdirSync(join(dir, subdir, 'nested'))
    symlinkSync('.', join(dir, subdir, 'self'))
    symlinkSync('..', join(dir, subdir, 'nested/up'))
    symlinkSync('nested/up/readme', join(dir, subdir, 'alias'))
    symlinkSync('future/file', join(dir, subdir, 'pending'))
    save()
    const record = await approve(preview(await installer.previewGithub(link + 'main/' + subdir, [])).token)
    expect(realpathSync(join(record.dir, 'self'))).toBe(realpathSync(record.dir))
    expect(realpathSync(join(record.dir, 'nested/up'))).toBe(realpathSync(record.dir))
    expect(realpathSync(join(record.dir, 'alias'))).toBe(realpathSync(join(record.dir, 'readme')))
    mkdirSync(join(record.dir, 'future'))
    writeFileSync(join(record.dir, 'future/file'), 'created')
    expect(realpathSync(join(record.dir, 'pending'))).toBe(realpathSync(join(record.dir, 'future/file')))
})

test('T2057 the link boundary is the selected folder regardless of its name', async () => {
    symlinkSync('../plugin/readme', join(dir, subdir, 'other'))
    save()
    expect(await installer.previewGithub(link + 'main/' + subdir, [])).toMatchObject({ status: 'refused', message: expect.stringMatching(/symbolic link/i) })
    expect(readdirSync(join(root, 'stage.noindex'))).toEqual([])
})

test('T2057 link chains stay within the selected folder', async () => {
    mkdirSync(join(dir, subdir, 'nested'))
    symlinkSync('..', join(dir, subdir, 'nested/up'))
    const path = process.platform === 'darwin' ? 'nested/UP' : 'nested/up'
    symlinkSync(path + '/../other', join(dir, subdir, 'other'))
    save()
    expect(await installer.previewGithub(link + 'main/' + subdir, [])).toMatchObject({ status: 'refused', message: expect.stringMatching(/symbolic link/i) })
})

test('T2057 an unchanged folder can move to an available pin after its old branch is gone', async () => {
    const remote = new PluginInstaller({
        stagingRoot: join(root, 'stage.noindex'), pluginsRoot: join(root, 'plugins.noindex'), cloneUrl: () => pathToFileURL(dir).href
    })
    git('checkout', '-qb', 'topic')
    plugin(subdir, 'calendar', '2.0.0')
    const old = save()
    const first = preview(await remote.previewGithub(link + 'topic/' + subdir, []))
    const installed = await remote.approve(first.token)
    if ('error' in installed) throw Error(installed.error)
    git('checkout', '-q', 'main')
    git('merge', '-q', '--squash', 'topic')
    git('commit', '-qm', 'combined')
    git('branch', '-qD', 'topic')
    const next = git('rev-parse', 'HEAD')
    expect(next).not.toBe(old)
    const update = preview(await remote.previewGithub(null, [installed.record], installed.record))
    expect(update.diff).toMatch(/unchanged/i)
    expect(update.previousCommit).toBe(old)
    expect(update.source).toMatchObject({ subdir, commit: next })
    const moved = await remote.approve(update.token)
    if ('error' in moved) throw Error(moved.error)
    expect(moved.record.source).toEqual(update.source)
    const other = preview(await remote.previewPinned({ id: 'calendar', repo, commit: next, subdir }, []))
    expect(other.source).toEqual(moved.record.source)
})

for (const [name, alias] of [['s', 'ſ'], ['ss', 'ß'], ['fi', 'ﬁ'], ['σ', 'ς']]) {
    test('T2057 folder boundary for alternate names ' + name + ' and ' + alias, async () => {
        // On a folding volume both spellings can refer to one link. On a case-sensitive
        // volume the other name can be missing. A parent step is unsafe in either case.
        for (const [stored, requested] of [[name, alias], [alias, name]]) {
            const folder = join(dir, subdir)
            symlinkSync('.', join(folder, stored))
            const path = stored === name ? [requested, requested, '..', '..'] : [requested, '..']
            symlinkSync(path.join('/'), join(folder, 'reference'))
            save()
            expect.soft(await installer.previewGithub(link + 'main/' + subdir, [])).toMatchObject({
                status: 'refused', message: expect.stringMatching(/symbolic link/i)
            })
            rmSync(join(folder, stored))
            rmSync(join(folder, 'reference'))
        }
    })
}

test('T2057 internal links can name future files but cannot backtrack from a missing component', async () => {
    symlinkSync('pending/../readme', join(dir, subdir, 'reference'))
    save()
    expect(await installer.previewGithub(link + 'main/' + subdir, [])).toMatchObject({
        status: 'refused', message: expect.stringMatching(/symbolic link/i)
    })
    expect(readdirSync(join(root, 'stage.noindex'))).toEqual([])
})

for (const form of ['NFC', 'NFD'] as const) {
    test('T2057 preserves ' + form + ' folder and file names through approval and pinned installation', async () => {
        // Set exact Git tree entries independently of the volume where the fixture runs.
        const folder = 'more/' + '달력'.normalize(form)
        const file = '일정.txt'.normalize(form)
        for (const [from, to] of [[PLUGIN_MANIFEST_FILE, PLUGIN_MANIFEST_FILE], ['readme', file]]) {
            const blob = git('rev-parse', 'HEAD:' + subdir + '/' + from)
            git('-c', 'core.precomposeunicode=false', 'update-index', '--add', '--cacheinfo', '100644,' + blob + ',' + folder + '/' + to)
        }
        git('-c', 'core.precomposeunicode=false', 'commit', '-qm', form)
        const pin = { id: 'calendar', repo, commit: git('rev-parse', 'HEAD'), subdir: folder }
        const url = link + 'main/' + folder.split('/').map(encodeURIComponent).join('/')
        const item = preview(await installer.previewGithub(url, []))
        expect(item.files.map(entry => entry.path).sort()).toEqual([PLUGIN_MANIFEST_FILE, file].sort())
        const record = await approve(item.token)
        expect(record.source).toMatchObject({ subdir: folder, commit: pin.commit })
        expect(readdirSync(record.dir).sort()).toEqual([PLUGIN_MANIFEST_FILE, file].sort())
        expect(readFileSync(join(record.dir, file), 'utf8')).toBe('calendar')
        const pinned = preview(await installer.previewPinned(pin, []))
        expect(pinned.source).toEqual(record.source)
        expect(pinned.files).toEqual(item.files)
        await installer.cancel(pinned.token)
    })
}
