import { expect, test } from '@playwright/test'
import fs from 'fs'
import { dirname, join } from 'path'
import { RemoteFiles } from '../../src/main/RemoteFiles'
import { sandbox } from './fixtures/fake-ssh-host'

const ownHome = process.env.HOME
test.afterEach(() => { process.env.HOME = ownHome })

function setup(cwd?: string) {
    const box = sandbox()
    const viewerHome = join(box.root, 'viewer-mac', 'home')
    fs.mkdirSync(viewerHome, { recursive: true })
    process.env.HOME = viewerHome
    const folder = join(box.root, 'viewer')
    const host = join(box.root, 'host')
    fs.mkdirSync(folder)
    fs.mkdirSync(host)
    const shell = join(box.bin, 'fakeshell')
    fs.writeFileSync(shell, fs.readFileSync(shell, 'utf8').replace('shift; exec', `shift; set -- "$(printf %s "$1" | sed 's|/viewer/|/host/|g')"; exec`))
    const names = new Set<string>()
    const files = new RemoteFiles({
        dir: join(box.root, 'data', 'remote-files'), sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'ctl'),
        session: () => ({ host: 'studio', cwd: cwd ?? folder }),
        mentioned: async (_, cwd) => new Set([...names, ...(cwd ? [join(cwd, 'relative.html')] : [])])
    })
    function write(name: string, content = 'local') {
        const path = join(folder, name)
        fs.writeFileSync(path, content)
        names.add(path)
        return path
    }
    /** a file in this Mac's home, which the chat names as `~/…` */
    function writeAtHome(name: string, content = 'local') {
        const path = join(viewerHome, name)
        fs.mkdirSync(dirname(path), { recursive: true })
        fs.writeFileSync(path, content)
        names.add(`~/${name}`)
        return `~/${name}`
    }
    const press = (path: string, source = false) => files.fetch('session', path, undefined, source ? 'source' : 'preview')
    const missing = (path: string) => ({ status: 'refused', reason: 'missing', message: `${path} is not on studio.` })
    /** this Mac was asked too, and says the same of everything that it does not open */
    const nowhere = (path: string) => ({ status: 'refused', reason: 'missing', message: `${path} is not on studio. This Mac has nothing to show there either.` })
    const offer = (path: string, localPath: string) => ({ status: 'refused', reason: 'missing', localPath, message: `${path} is not on studio. It is on this Mac.` })
    return { ...box, files, folder, host, write, writeAtHome, viewerHome, press, names, missing, nowhere, offer }
}

test('T1950 only an explicit full link and confirmed absence offer this Mac’s preview', async () => {
    const { press, write, names, files, host, folder, log, missing, offer } = setup()
    const path = write('review.html')
    names.clear()
    expect(await press(path)).toMatchObject({ reason: 'not_mentioned' })
    expect(fs.readFileSync(log, 'utf8')).toBe('')
    names.add(path)
    expect(await files.fetch('session', path)).toEqual(missing(path))
    expect.soft(await press(path)).toEqual(offer('review.html', path))
    fs.writeFileSync(join(folder, 'relative.html'), 'local')
    expect(await press('relative.html')).toEqual(missing('relative.html'))
    expect(await press(join(folder, 'relative.html'))).toEqual(missing(join(folder, 'relative.html')))
    fs.writeFileSync(join(host, 'review.html'), 'host')
    const remote = await press(path)
    expect(remote.status === 'ok' && fs.readFileSync(remote.path, 'utf8')).toBe('host')
})

test('T1950 no existence hint for absent, protected, redirected, non-previewable or oversized files', async () => {
    const { press, write, folder, nowhere } = setup()
    const gone = write('gone.txt')
    fs.unlinkSync(gone)
    const secret = write('credentials.md')
    const link = write('report.md')
    fs.unlinkSync(link)
    fs.symlinkSync(secret, link)
    const dataLink = write('settings.md')
    const data = join(folder, '..', 'data')
    fs.mkdirSync(data)
    fs.writeFileSync(join(data, 'settings.md'), 'private')
    fs.unlinkSync(dataLink)
    fs.symlinkSync(join(data, 'settings.md'), dataLink)
    const directory = write('folder.txt')
    fs.unlinkSync(directory)
    fs.mkdirSync(directory)
    const large = write('long.md')
    fs.truncateSync(large, 500_001)
    const image = write('large.png')
    fs.truncateSync(image, 10_000_001)
    const doc = write('long.html')
    fs.truncateSync(doc, 64 * 1024 * 1024 + 1)
    for (const path of [gone, secret, link, dataLink, directory, large, image, doc, write('.env'), write('notes.pdf'), write('binary.txt', 'a\0b')]) {
        expect.soft(await press(path)).toEqual(nowhere(path))
    }
    const ordinary = write('readme.md')
    const alias = write('linked.md')
    fs.unlinkSync(alias)
    fs.symlinkSync(ordinary, alias)
    expect(await press(alias)).toMatchObject({ localPath: expect.any(String) })
    const source = write('source.html', 'a'.repeat(500_001))
    expect.soft(await press(source, true)).toEqual(nowhere(source))
    expect(await press(join(folder, 'source.html'))).toMatchObject({ localPath: expect.any(String) })
})

test('T1950 a refused or failed host read cannot offer a local namesake', async () => {
    const { press, write, root, host } = setup()
    const path = write('review.md')
    const other = join(host, 'review.md')
    fs.mkdirSync(other)
    expect(await press(path)).toMatchObject({ status: 'refused', reason: 'not_file' })
    fs.rmdirSync(other)
    fs.symlinkSync(other, other)
    expect.soft(await press(path)).toEqual({ status: 'refused', reason: 'unreadable', message: `studio could not open ${path}.` })
    fs.writeFileSync(join(root, 'fail-hosts'), 'studio\n')
    expect(await press(path)).toEqual({ status: 'refused', reason: 'unreachable', message: 'Could not reach studio.' })
})

test('T1950 an absent target permits a preview while an inaccessible file stays on its host', async () => {
    const { press, write, folder, host } = setup()
    const dangling = write('report.md')
    fs.symlinkSync('absent.md', join(host, 'report.md'))
    fs.mkdirSync(join(folder, 'notes'))
    fs.writeFileSync(join(host, 'notes'), 'file')
    const child = write('notes/detail.md')
    const locked = write('locked.md')
    const peerFile = join(host, 'locked.md')
    fs.writeFileSync(peerFile, 'peer')
    fs.chmodSync(peerFile, 0)
    try {
        for (const path of [dangling, child]) {
            expect.soft(await press(path)).toMatchObject({ reason: 'missing', localPath: expect.any(String) })
        }
        if (process.getuid?.() !== 0) {
            expect.soft(await press(locked)).toEqual({ status: 'refused', reason: 'unreadable', message: `studio could not open ${locked}.` })
        }
    } finally {
        fs.chmodSync(peerFile, 0o600)
    }
})

test('T1950 a minimal host follows broken links and distinguishes a folder it cannot read', async () => {
    const { press, write, host, folder, bin } = setup()
    const shell = join(bin, 'fakeshell')
    fs.symlinkSync('/bin/ls', join(bin, 'ls'))
    fs.writeFileSync(shell, fs.readFileSync(shell, 'utf8').replace('exec /bin/sh -c', 'PATH="${PATH%%:*}" exec /bin/sh -c'))
    const dangling = write('missing.md')
    fs.symlinkSync('gone', join(host, 'missing.md'))
    fs.mkdirSync(join(folder, 'archive'))
    const child = write('archive/review.md')
    const parent = join(host, 'archive')
    fs.writeFileSync(parent, 'file')
    expect.soft(await press(dangling)).toMatchObject({ reason: 'missing', localPath: expect.any(String) })
    expect.soft(await press(child)).toMatchObject({ reason: 'missing', localPath: expect.any(String) })
    if (process.getuid?.() === 0) return
    fs.unlinkSync(parent)
    fs.mkdirSync(parent, 0)
    try {
        expect(await press(child)).toEqual({ status: 'refused', reason: 'unreadable', message: `studio could not open ${child}.` })
    } finally {
        fs.chmodSync(parent, 0o700)
    }
})

test('T1950 an unusable Perl falls back to ls but a read refusal stands', async () => {
    const { press, write, bin } = setup()
    const path = write('review.md')
    const perl = join(bin, 'perl')
    fs.writeFileSync(perl, '#!/bin/sh\nexit 126\n', { mode: 0o755 })
    expect.soft(await press(path)).toMatchObject({ reason: 'missing', localPath: expect.any(String) })
    fs.writeFileSync(perl, '#!/bin/sh\nexit 1\n')
    expect(await press(path)).toEqual({ status: 'refused', reason: 'unreadable', message: `studio could not open ${path}.` })
})

test('T1950 a ~/ link absent from the host\'s home is looked for in this Mac\'s home, and named as written', async () => {
    const { press, files, writeAtHome, viewerHome, home, names, log, missing, nowhere, offer } = setup()
    expect(viewerHome).not.toBe(home)
    const path = writeAtHome('Downloads/review.html')
    names.clear()
    expect(await press(path)).toMatchObject({ reason: 'not_mentioned' })
    expect(fs.readFileSync(log, 'utf8')).toBe('')
    names.add(path)
    expect(await files.fetch('session', path), 'a document drawn in the chat').toEqual(missing(path))
    expect.soft(await press(path)).toEqual(offer(path, join(viewerHome, 'Downloads/review.html')))
    expect.soft(await press(path, true)).toEqual(offer(path, join(viewerHome, 'Downloads/review.html')))
    fs.unlinkSync(join(viewerHome, 'Downloads/review.html'))
    expect.soft(await press(path)).toEqual(nowhere(path))
    fs.mkdirSync(join(home, 'Downloads'))
    fs.writeFileSync(join(home, 'Downloads/review.html'), 'host')
    writeAtHome('Downloads/review.html')
    const remote = await press(path)
    expect(remote.status === 'ok' && fs.readFileSync(remote.path, 'utf8')).toBe('host')
})

test('T1950 what this Mac does not open at a ~/ link is told apart from nothing by no word', async () => {
    const { press, writeAtHome, viewerHome, root, names, missing, nowhere, offer } = setup()
    const at = (path: string) => join(viewerHome, path.slice(2))
    const redirect = (path: string, to: string) => {
        fs.unlinkSync(at(path))
        fs.symlinkSync(to, at(path))
        return path
    }
    const gone = writeAtHome('gone.md')
    fs.unlinkSync(at(gone))
    const key = writeAtHome('.ssh/notes.md')
    const directory = writeAtHome('folder.md')
    fs.unlinkSync(at(directory))
    fs.mkdirSync(at(directory))
    const large = writeAtHome('long.md')
    fs.truncateSync(at(large), 500_001)
    fs.mkdirSync(join(root, 'data'))
    fs.writeFileSync(join(root, 'data', 'settings.md'), 'private')
    const refusals = [
        gone, key, directory, large, writeAtHome('.env'), writeAtHome('notes.pdf'), writeAtHome('binary.txt', 'a\0b'),
        redirect(writeAtHome('report.md'), at(key)),
        redirect(writeAtHome('settings.md'), join(root, 'data', 'settings.md'))
    ]
    for (const path of refusals) expect.soft(await press(path)).toEqual(nowhere(path))

    const outside = join(viewerHome, '..', 'outside.md')
    fs.writeFileSync(outside, 'outside the home')
    for (const path of ['~/../outside.md', '~/./gone.md', '~//gone.md', '~/Downloads/../.env']) {
        names.add(path)
        expect.soft(await press(path), 'not a plain path: this Mac is not asked').toEqual(missing(path))
    }
    const linked = redirect(writeAtHome('linked.md'), outside)
    expect.soft(await press(linked), 'as an absolute link: the real file decides').toEqual(offer(linked, at(linked)))
})

test('T1950 a host that refuses or does not answer gives no word of this Mac\'s home', async () => {
    const { press, writeAtHome, home, root } = setup()
    const path = writeAtHome('review.md')
    const other = join(home, 'review.md')
    fs.mkdirSync(other)
    expect(await press(path)).toMatchObject({ status: 'refused', reason: 'not_file' })
    fs.rmdirSync(other)
    fs.symlinkSync(other, other)
    expect(await press(path)).toEqual({ status: 'refused', reason: 'unreadable', message: `studio could not open ${path}.` })
    fs.writeFileSync(join(root, 'fail-hosts'), 'studio\n')
    expect(await press(path)).toEqual({ status: 'refused', reason: 'unreachable', message: 'Could not reach studio.' })
})

test('T1950 a relative name in a session whose folder is under ~/ is not looked for here', async () => {
    const { press, writeAtHome, names, missing } = setup('~/proj')
    const path = writeAtHome('proj/review.md')
    names.clear()
    names.add('~/proj/other.md')
    names.add('review.md')
    expect(await press('review.md')).toMatchObject({ reason: 'not_mentioned' })
    names.add(path)
    expect(await press('review.md')).toEqual(missing('review.md'))
})
