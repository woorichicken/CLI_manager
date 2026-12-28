import { expect, test } from '@playwright/test'
import fs from 'fs'
import { join } from 'path'
import { RemoteFiles } from '../../src/main/RemoteFiles'
import { sandbox } from './fixtures/fake-ssh-host'

function setup() {
    const box = sandbox()
    const folder = join(box.root, 'viewer')
    const host = join(box.root, 'host')
    fs.mkdirSync(folder)
    fs.mkdirSync(host)
    const shell = join(box.bin, 'fakeshell')
    fs.writeFileSync(shell, fs.readFileSync(shell, 'utf8').replace('shift; exec', `shift; set -- "$(printf %s "$1" | sed 's|/viewer/|/host/|g')"; exec`))
    const names = new Set<string>()
    const files = new RemoteFiles({
        dir: join(box.root, 'data', 'remote-files'), sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'ctl'),
        session: () => ({ host: 'studio', cwd: folder }),
        mentioned: async (_, cwd) => new Set([...names, ...(cwd ? [join(cwd, 'relative.html')] : [])])
    })
    function write(name: string, content = 'local') {
        const path = join(folder, name)
        fs.writeFileSync(path, content)
        names.add(path)
        return path
    }
    const press = (path: string, source = false) => files.fetch('session', path, undefined, source ? 'source' : 'preview')
    const missing = (path: string) => ({ status: 'refused', reason: 'missing', message: `${path} is not on studio.` })
    return { ...box, files, folder, host, write, press, names, missing }
}

test('T1950 only an explicit absolute link and confirmed absence offer this Mac’s preview', async () => {
    const { press, write, names, files, host, folder, log, missing } = setup()
    const path = write('review.html')
    names.clear()
    expect(await press(path)).toMatchObject({ reason: 'not_mentioned' })
    expect(fs.readFileSync(log, 'utf8')).toBe('')
    names.add(path)
    expect(await files.fetch('session', path)).toEqual(missing(path))
    expect.soft(await press(path)).toMatchObject({ status: 'refused', reason: 'missing', localAvailable: true })
    fs.writeFileSync(join(folder, 'relative.html'), 'local')
    expect(await press('relative.html')).toEqual(missing('relative.html'))
    expect(await press(join(folder, 'relative.html'))).toEqual(missing(join(folder, 'relative.html')))
    names.add('~/review.html')
    expect(await press('~/review.html')).toEqual(missing('~/review.html'))
    fs.writeFileSync(join(host, 'review.html'), 'host')
    const remote = await press(path)
    expect(remote.status === 'ok' && fs.readFileSync(remote.path, 'utf8')).toBe('host')
})

test('T1950 no existence hint for absent, protected, redirected, non-previewable or oversized files', async () => {
    const { press, write, folder, missing } = setup()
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
        expect(await press(path)).toEqual(missing(path))
    }
    const ordinary = write('readme.md')
    const alias = write('linked.md')
    fs.unlinkSync(alias)
    fs.symlinkSync(ordinary, alias)
    expect(await press(alias)).toMatchObject({ localAvailable: true })
    const source = write('source.html', 'a'.repeat(500_001))
    expect(await press(source, true)).toEqual(missing(source))
    expect(await press(join(folder, 'source.html'))).toMatchObject({ localAvailable: true })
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
            expect.soft(await press(path)).toMatchObject({ reason: 'missing', localAvailable: true })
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
    expect.soft(await press(dangling)).toMatchObject({ reason: 'missing', localAvailable: true })
    expect.soft(await press(child)).toMatchObject({ reason: 'missing', localAvailable: true })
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
    expect.soft(await press(path)).toMatchObject({ reason: 'missing', localAvailable: true })
    fs.writeFileSync(perl, '#!/bin/sh\nexit 1\n')
    expect(await press(path)).toEqual({ status: 'refused', reason: 'unreadable', message: `studio could not open ${path}.` })
})
