import { expect, test } from '@playwright/test'
import { execFileSync, spawnSync } from 'child_process'
import { createHash, randomBytes, randomUUID } from 'crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { gzipSync } from 'zlib'
import { remoteCodeCreate } from '../../src/main/RemoteCodeFolder'
import { sendRemoteCode } from '../../src/main/RemoteCode'
import { remoteCodePreview } from '../../src/main/RemoteCodeSnapshot'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

let box: Sandbox, root: string
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd: root, env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8'
}).trim()
function write(name: string, data: string | Buffer) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), data)
}
function commit() {
    git('add', '-Af')
    git('commit', '-qm', 'Snapshot test')
    return git('rev-parse', 'HEAD')
}
const send = (preview: unknown) => sendRemoteCode(join(box.bin, 'ssh'), root, { host: 'worker' }, preview)

test.beforeEach(() => {
    box = sandbox()
    root = join(box.root, 'project')
    mkdirSync(root)
    git('init', '-q')
})
test.afterEach(() => rmSync(box.root, { recursive: true, force: true }))

test('T2055 only the selected Git root and the exact previewed commit can be sent', async () => {
    expect(await remoteCodePreview(root)).toBeNull()
    write('project/main', 'one')
    const head = commit()
    expect(await remoteCodePreview(join(root, 'project'))).toBeNull()
    const preview = await remoteCodePreview(root)
    expect(preview).toMatchObject({ commit: head, changes: 0, excluded: [], id: expect.stringMatching(/^[a-f0-9-]{36}$/) })
    expect((await remoteCodePreview(root))?.id).not.toBe(preview?.id)
    write('project/main', 'two')
    commit()
    await expect(send(preview)).rejects.toThrow(/commit changed/)
})

test('T2055 the preview accounts for every omission and all other Git hashes and modes reach ssh unchanged', async () => {
    write('auth/index.ts', 'const token = getToken()')
    write('tokens.css', '/* token: fixture */')
    write('empty', '')
    write('src/한 글.sh', '#!/bin/sh\n')
    chmodSync(join(root, 'src/한 글.sh'), 0o755)
    for (const name of ['movie.mp4', 'sound.mp3', 'archive.gz', 'other.bin']) write(name, Buffer.from([0, 255, 2]))
    write('large.dat', Buffer.alloc(9 * 1024 * 1024))
    write('pointer', 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize 123\n')
    for (const name of ['.env.example', '.env.local.sample', '.env.template', '.environment', 'folder.key/file', 'id_rsa/readme']) write(name, 'example')
    const hidden = ['.env', 'sub/.env.local', 'private.pem', 'user.p12', 'cert.pfx', 'one.key', 'sub/id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519']
    for (const name of hidden) write(name, 'fixture')
    symlinkSync('empty', join(root, 'link'))
    symlinkSync('../auth/index.ts', join(root, 'src/link'))
    symlinkSync('..', join(root, 'src/up'))
    symlinkSync('../../outside', join(root, 'src/out'))
    symlinkSync('up/../outside', join(root, 'src/indirect'))
    symlinkSync(join(root, 'empty'), join(root, 'absolute'))
    const first = commit()
    git('update-index', '--add', '--cacheinfo', '160000', first, 'module')
    git('commit', '-qm', 'Add a gitlink')
    mkdirSync(join(root, 'module'))
    renameSync(join(root, 'empty'), join(root, 'renamed'))
    git('add', 'empty', 'renamed')
    write('src/한 글.sh', 'edited')
    write('extra/one', 'untracked')
    write('extra/two', 'untracked')
    const preview = await remoteCodePreview(root)
    expect(preview?.changes).toBe(4)
    const excluded = [...hidden, 'src/out', 'src/indirect', 'absolute', 'module'].sort()
    expect(preview?.excluded.slice().sort()).toEqual(excluded)
    const remote = await send(preview)
    expect(remote.code?.excluded).toEqual(preview?.excluded)
    const folder = join(box.home, remote.cwd!.slice(2))
    const expected = git('ls-tree', '-rz', 'HEAD').split('\0').filter(line => line && !excluded.includes(line.split('\t')[1]))
    const actual: string[] = []
    const pending = readdirSync(folder)
    while (pending.length) {
        const name = pending.pop()!
        const path = join(folder, name)
        const info = lstatSync(path)
        if (info.isDirectory()) {
            pending.push(...readdirSync(path).map(child => join(name, child)))
            continue
        }
        const mode = info.isSymbolicLink() ? '120000' : info.mode & 0o111 ? '100755' : '100644'
        const data = info.isSymbolicLink() ? readlinkSync(path, 'buffer') : readFileSync(path)
        const hash = createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex')
        actual.push(`${mode} blob ${hash}\t${name}`)
    }
    expect(actual.sort()).toEqual(expected.sort())
})

test('T2055 an oversized commit is refused before ssh', async () => {
    write('large', Buffer.alloc(1024 * 1024))
    const oid = git('hash-object', '-w', 'large')
    git('update-index', '--add', ...Array.from({ length: 129 }, (_, i) => ['--cacheinfo', '100644', oid, String(i)]).flat())
    git('commit', '-qm', 'Large tree')
    const preview = await remoteCodePreview(root)
    expect(preview?.problem).toMatch(/129 MiB.*128 MiB/)
    await expect(send(preview)).rejects.toThrow(/129 MiB.*128 MiB/)
    expect(readdirSync(box.home)).toEqual([])
})

test('T2055 the idle limit follows slow writes and unpacking, but stops a stalled ssh', async () => {
    const ssh = join(box.bin, 'ssh')
    const upload = () => sendRemoteCode(ssh, root, { host: 'worker' }, undefined, { idleMs: 800 })
    write('binary', randomBytes(2 * 1024 * 1024))
    commit()
    writeFileSync(ssh, `#!/usr/bin/env python3
import sys, time
while sys.stdin.buffer.read(65536):
    time.sleep(0.06)
for _ in range(8):
    print('unpacking', flush=True)
    time.sleep(0.25)
print('created')
`)
    await expect(upload()).resolves.toHaveProperty('code')
    writeFileSync(ssh, '#!/bin/sh\ncat >/dev/null\nexec sleep 3\n')
    await expect(upload()).rejects.toThrow(/no progress/i)
})

test('T2055 follows the host home but never a link beneath it', async () => {
    write('main', 'sent')
    commit()
    const physical = join(box.root, 'physical home')
    renameSync(box.home, physical)
    symlinkSync(physical, box.home)
    const sent = await send(await remoteCodePreview(root))
    expect(readFileSync(join(physical, sent.cwd!.slice(2), 'main'), 'utf8')).toBe('sent')
    const work = join(physical, '.climanager', 'work')
    renameSync(work, work + '-actual')
    symlinkSync(work + '-actual', work)
    await expect(send(await remoteCodePreview(root))).rejects.toThrow(/Could not send/)
    expect(readdirSync(work + '-actual')).toEqual([sent.code!.id])
})

test('T2055 the receiver checks links after even the last link has been created', () => {
    const code = { id: randomUUID(), owner: randomUUID(), commit: 'a'.repeat(40), excluded: [] }
    const rows = [{ path: 'first', link: 'last/../outside' }, { path: 'last', link: '.' }]
    const result = spawnSync('/bin/sh', ['-c', remoteCodeCreate(code)], {
        env: { HOME: box.home, PATH: '/usr/bin:/bin' }, input: gzipSync(JSON.stringify(rows) + '\n'), encoding: 'utf8'
    })
    expect(result.status).toBe(1)
    expect(result.stdout.trim()).toBe('code-outside 0')
    expect(existsSync(join(box.home, '.climanager', 'work', code.id, 'owner'))).toBe(false)
})

for (const [kind, first, second] of [['case', 'Readme', 'README'], ['normalization', '한글', '한글'.normalize('NFD')]]) {
    test(`T2055 reports the name of a link that escapes because of host ${kind} rules`, async () => {
        symlinkSync('.', join(root, first))
        symlinkSync(second + '/../outside', join(root, 'entry'))
        commit()
        const preview = await remoteCodePreview(root)
        expect(preview?.excluded).toEqual([])
        writeFileSync(join(box.home, first), '')
        if (!existsSync(join(box.home, second))) {
            await expect(send(preview)).resolves.toHaveProperty('code')
            return
        }
        await expect(send(preview)).rejects.toThrow(/entry.*outside the project/)
        expect(existsSync(join(box.home, '.climanager', 'work', preview!.id, 'owner'))).toBe(false)
    })

    test(`T2055 reports file names that collide under host ${kind} rules`, async () => {
        write('source', 'fixture')
        const oid = git('hash-object', '-w', 'source')
        for (const name of [first, second]) git('-c', 'core.ignorecase=false', '-c', 'core.precomposeunicode=false', 'update-index', '--add', '--cacheinfo', '100644', oid, name)
        git('commit', '-qm', 'Distinct Git names')
        const preview = await remoteCodePreview(root)
        writeFileSync(join(box.home, first), '')
        if (!existsSync(join(box.home, second))) {
            await expect(send(preview)).resolves.toHaveProperty('code')
            return
        }
        const result = send(preview)
        await expect(result).rejects.toThrow(/name conflict.*case.*normalization/i)
        await expect(result).rejects.toThrow(first)
        await expect(result).rejects.toThrow(second)
        expect(existsSync(join(box.home, '.climanager', 'work', preview!.id, 'owner'))).toBe(false)
    })
}
