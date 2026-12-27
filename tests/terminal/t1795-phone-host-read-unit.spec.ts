import { expect, test } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import { join } from 'path'
import '../../src/main/phone/PhoneServer'
import { phoneHostCheck, phoneReadScript } from '../../src/main/phone/phoneHostRead'
import { REMOTE_FILE_MAX_BYTES, RemoteFiles, type RemoteFileSession } from '../../src/main/RemoteFiles'
import { shQuote } from '../../src/shared/remoteSession'
import { sandbox } from './fixtures/fake-ssh-host'

const roots: string[] = []
test.afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function setup() {
    const box = sandbox()
    roots.push(box.root)
    const dir = join(box.root, 'remote-files')
    const proj = join(box.home, 'proj')
    fs.mkdirSync(proj)
    const named = new Set<string>()
    const controller = new AbortController()
    const state: { session: RemoteFileSession | null; onMention?: () => void } = { session: { host: 'test-peer', cwd: '~/proj' } }
    const files = new RemoteFiles({
        dir,
        controlDir: join(box.root, 'ctl'),
        sshBinary: join(box.bin, 'ssh'),
        session: id => id === 'test-session' ? state.session : null,
        mentioned: async () => {
            state.onMention?.()
            return named
        }
    })
    const read = (raw: string) => files.fetchPhone('test-session', raw, controller.signal)
    const log = () => fs.readFileSync(box.log, 'utf8')
    return { ...box, dir, proj, named, controller, state, files, read, log }
}

test.describe('T1795 opening a link on the session host', () => {
    test('a new grant on every press, no host contact or existence hint without it', async () => {
        const box = setup()
        fs.writeFileSync(join(box.proj, 'paper.txt'), 'from host')
        for (const name of ['paper.txt', 'absent.txt']) expect(await box.read(name)).toEqual({ ok: false, reason: 'not_mentioned' })
        expect(box.log()).toBe('')
        box.named.add('~/proj/paper.txt')
        const result = await box.read('paper.txt')
        expect(result).toMatchObject({ ok: true, name: 'paper.txt', extension: 'txt', requested: '~/proj/paper.txt' })
        expect(result.ok && result.bytes.toString()).toBe('from host')
        expect(fs.existsSync(box.dir)).toBe(false)
        const calls = box.log()
        expect(calls.trim().split('\n')).toEqual(['ssh test-peer', 'ssh test-peer'])
        box.named.clear()
        expect(await box.read('paper.txt')).toEqual({ ok: false, reason: 'not_mentioned' })
        expect(box.log()).toBe(calls)
    })

    test('malformed or unresolved paths, redirected session and revoked request stop before ssh', async () => {
        const box = setup()
        for (const path of ['a\nb.md', '가'.repeat(1400), '']) expect(await box.read(path)).toEqual({ ok: false, reason: 'bad_path' })
        box.state.session = { host: 'test-peer' }
        expect.soft(await box.read('relative.md')).toEqual({ ok: false, reason: 'unknown_cwd' })
        box.named.add('~/paper.txt')
        box.state.onMention = () => { box.state.session = { host: 'changed' } }
        expect(await box.read('~/paper.txt')).toEqual({ ok: false, reason: 'session_changed' })
        box.state.onMention = () => box.controller.abort()
        expect(await box.read('~/paper.txt')).toEqual({ ok: false, reason: 'revoked' })
        expect(box.log()).toBe('')
    })

    test('a missing host never reads even an existing local namesake', async () => {
        const box = setup()
        const local = join(box.proj, 'here.txt')
        fs.writeFileSync(local, 'local')
        box.named.add(local)
        fs.writeFileSync(join(box.root, 'fail-hosts'), 'test-peer\n')
        expect(await box.read(local)).toEqual({ ok: false, reason: 'unreachable' })
        expect(box.log()).toBe('ssh test-peer\n')
    })

    test('disconnect terminates the held ssh', async () => {
        const box = setup()
        box.named.add('~/proj/report.md')
        fs.writeFileSync(join(box.root, 'ssh-hold'), '')
        const pending = box.read('report.md')
        try {
            await expect.poll(box.log).toContain('ssh test-peer')
            box.controller.abort()
            await expect.poll(() => Promise.race([pending, new Promise(resolve => setTimeout(resolve, 100))]), { timeout: 2000 }).toEqual({ ok: false, reason: 'revoked' })
        } finally {
            fs.unlinkSync(join(box.root, 'ssh-hold'))
        }
        expect(box.log()).toBe('ssh test-peer\n')
    })
})

test.describe('T1796 phone policy on host', () => {
    test('an ordinary symlink works, the asked and real names, moved store and allowed roots are checked separately', async () => {
        const box = setup()
        const target = join(box.proj, 'note.txt')
        fs.writeFileSync(target, 'host words')
        fs.symlinkSync(target, join(box.proj, 'ok.md'))
        fs.symlinkSync(target, join(box.proj, '.env.local'))
        fs.mkdirSync(join(box.home, '.ssh'))
        fs.writeFileSync(join(box.home, '.ssh', 'memo'), 'protected')
        fs.symlinkSync(join(box.home, '.ssh', 'memo'), join(box.proj, 'alias.md'))
        fs.mkdirSync(join(box.home, 'moved'))
        fs.symlinkSync('moved', join(box.home, '.aws'))
        fs.writeFileSync(join(box.home, 'moved', 'notes.txt'), 'protected')
        fs.symlinkSync('/usr/bin/true', join(box.proj, 'outside.md'))
        const denied = [
            ['~/proj/.env.local', 'protected'],
            ['~/proj/alias.md', 'protected'],
            ['~/moved/notes.txt', 'protected'],
            ['~/proj/outside.md', 'outside_roots'],
            ['~/proj/missing.md', 'not_found'],
            ['~/proj', 'not_a_file']
        ]
        for (const [path, reason] of denied) {
            box.named.add(path)
            expect(await box.read(path), path).toEqual({ ok: false, reason })
        }
        expect(box.log().trim().split('\n')).toHaveLength(denied.length)
        box.named.add('~/proj/ok.md')
        const allowed = await box.read('ok.md')
        expect(allowed).toMatchObject({ ok: true, name: 'ok.md', extension: 'txt' })
        expect(allowed.ok && allowed.bytes.toString()).toBe('host words')
    })

    test('a linked HOME protects both the asked home and the real home, including a relocated store', async () => {
        const box = setup()
        const actual = join(box.root, 'actual-home')
        fs.renameSync(box.home, actual)
        fs.symlinkSync(actual, box.home)
        fs.mkdirSync(join(actual, '.ssh'))
        fs.writeFileSync(join(actual, '.ssh', 'memo.txt'), 'protected')
        fs.writeFileSync(join(actual, 'public.txt'), 'visible')
        fs.symlinkSync('../public.txt', join(actual, '.ssh', 'public.txt'))
        fs.symlinkSync('.ssh/memo.txt', join(actual, 'private.txt'))
        fs.mkdirSync(join(actual, 'profile'))
        fs.mkdirSync(join(actual, 'Library/Application Support'), { recursive: true })
        fs.symlinkSync('../../profile', join(actual, 'Library/Application Support/CLI Manager'))
        fs.writeFileSync(join(actual, 'profile', 'prefs.json'), '{}')
        for (const name of ['~/.ssh/public.txt', '~/private.txt', '~/profile/prefs.json']) {
            box.named.add(name)
            expect(await box.read(name), name).toEqual({ ok: false, reason: 'protected' })
        }
        box.named.add('~/public.txt')
        const visible = await box.read('~/public.txt')
        expect(visible.ok && visible.bytes.toString()).toBe('visible')
    })

    test('FIFO and files over the smaller cap never reach the copy step', async () => {
        const box = setup()
        execFileSync('mkfifo', [join(box.proj, 'pipe')])
        const large = join(box.proj, 'large')
        fs.writeFileSync(large, '')
        fs.truncateSync(large, REMOTE_FILE_MAX_BYTES + 1)
        box.named.add('~/proj/pipe').add('~/proj/large')
        expect(await box.read('pipe')).toEqual({ ok: false, reason: 'not_a_file' })
        expect(await box.read('large')).toEqual({ ok: false, reason: 'too_large' })
        expect(box.log().trim().split('\n')).toHaveLength(2)
    })

    for (const [change, action] of [
        ['file replaced with equal size', 'mv "$HOME/proj/other" "$HOME/proj/paper"'],
        ['file grew past limit', 'dd if=/dev/zero of="$HOME/proj/paper" bs=1 count=1 seek=' + REMOTE_FILE_MAX_BYTES],
        ['file grew', 'printf x >> "$HOME/proj/paper"'],
        ['link changed to a large protected file', 'mkdir "$HOME/.ssh" && dd if=/dev/zero of="$HOME/.ssh/large" bs=1 count=1 seek=' + REMOTE_FILE_MAX_BYTES + ' && ln -sf ../.ssh/large "$HOME/proj/paper"'],
        ['link replaced', 'ln -sf other "$HOME/proj/paper"'],
        ['file became a pipe', 'rm "$HOME/proj/paper" && mkfifo "$HOME/proj/paper"']
    ]) {
        test('refuses changes between probe and copy — ' + change, async () => {
            const box = setup()
            fs.writeFileSync(join(box.proj, 'paper'), 'alpha')
            fs.writeFileSync(join(box.proj, 'other'), 'bravo')
            box.named.add('~/proj/paper')
            const shell = join(box.bin, 'fakeshell')
            const trigger = shQuote(join(box.root, 'copy'))
            const script = fs.readFileSync(shell, 'utf8')
            fs.writeFileSync(shell, script.replace('#!/bin/sh', '#!/bin/sh\nif [ -e ' + trigger + ' ]; then ' + action + '; else touch ' + trigger + '; fi'))
            const reply = await box.read('paper')
            expect(reply.ok).toBe(false)
            if (change === 'link changed to a large protected file') expect(reply).toEqual({ ok: false, reason: 'unreadable' })
            if (change === 'file grew past limit') expect(reply).toEqual({ ok: false, reason: 'too_large' })
            expect(box.log().trim().split('\n')).toHaveLength(2)
        })
    }
})

test('T1796 a host file growing during the descriptor read is discarded', async () => {
    const box = setup()
    box.named.add('~/proj/paper')
    fs.writeFileSync(join(box.proj, 'paper'), 'alpha')
    const spy = join(box.bin, 'python3')
    fs.writeFileSync(spy, [
        '#!/usr/bin/python3 -I',
        'import sys',
        'source = sys.argv[sys.argv.index("-c") + 1]',
        'point = "data = f.read(checked[\'size\'])"',
        'source = source.replace(point, point + "\\n        with open(requested, \'ab\') as growing: growing.write(b\'x\')")',
        'sys.argv = ["-c", sys.argv[-1]]',
        'exec(source)'
    ].join('\n'), { mode: 0o755 })
    expect(await box.read('paper')).toEqual({ ok: false, reason: 'unreadable' })
    expect(fs.readFileSync(join(box.proj, 'paper'), 'utf8')).toBe('alphax')
})

test('T1796 the descriptor supplies the stored name and the phone independently judges it', () => {
    const box = setup()
    const stored = join(box.proj, 'Report.txt')
    fs.writeFileSync(stored, 'fixture')
    const path = fs.existsSync(join(box.proj, 'report.txt')) ? '~/proj/report.txt' : '~/proj/Report.txt'
    const output = execFileSync('/bin/sh', ['-c', phoneReadScript(path, '~/proj', REMOTE_FILE_MAX_BYTES, 'PROBE')], { env: { HOME: box.home, PATH: '/usr/bin:/bin' } })
    const metadata = JSON.parse(output.toString().split('\n')[1])
    if (process.platform === 'darwin') expect.soft(metadata.disk).toBe(fs.realpathSync.native(stored))
    expect(phoneHostCheck(Buffer.from(JSON.stringify({ ...metadata, disk: join(metadata.homes[1], '.ssh/config') })), REMOTE_FILE_MAX_BYTES))
        .toEqual({ ok: false, reason: 'protected' })
})

test('T1796 outside and protected precede file kind and size', async () => {
    const box = setup()
    fs.mkdirSync(join(box.home, '.ssh'))
    const large = join(box.home, '.ssh', 'large')
    fs.writeFileSync(large, '')
    fs.truncateSync(large, REMOTE_FILE_MAX_BYTES + 1)
    for (const [path, reason] of [['/etc', 'outside_roots'], ['~/.ssh', 'protected'], ['~/.ssh/large', 'protected']]) {
        box.named.add(path)
        expect.soft(await box.read(path), path).toEqual({ ok: false, reason })
    }
    expect(box.log().trim().split('\n')).toHaveLength(3)
})

test('T1796 only missing or unexecutable Python maps to no_python', async () => {
    const box = setup()
    box.named.add('~/proj/report.md')
    for (const [code, reason] of [[126, 'no_python'], [127, 'no_python'], [1, 'unreadable'], [2, 'unreadable']]) {
        fs.writeFileSync(join(box.bin, 'python3'), '#!/bin/sh\nexit ' + code + '\n', { mode: 0o755 })
        expect.soft(await box.read('report.md'), 'exit ' + code).toEqual({ ok: false, reason })
    }
})

test('T1796 without Apple developer tools the system Python is not launched', async () => {
    const box = setup()
    const log = join(box.root, 'checked-tools')
    fs.writeFileSync(join(box.bin, 'uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o755 })
    fs.writeFileSync(join(box.bin, 'xcode-select'), '#!/bin/sh\ntouch ' + shQuote(log) + '\nexit 1\n', { mode: 0o755 })
    box.named.add('~/proj/report.md')
    fs.writeFileSync(join(box.proj, 'report.md'), 'fixture')
    expect.soft(await box.read('report.md')).toEqual({ ok: false, reason: 'no_python' })
    expect(fs.existsSync(log)).toBe(true)
})

function hostPython(bin: string, prelude: string[]) {
    fs.writeFileSync(join(bin, 'python3'), [
        '#!/usr/bin/python3 -I',
        'import os, sys, fcntl',
        'source = sys.argv[sys.argv.index("-c") + 1]',
        'sys.argv = ["-c", sys.argv[-1]]',
        ...prelude,
        'exec(source)'
    ].join('\n'), { mode: 0o755 })
}

test('T1796 an older Python without the F_GETPATH name still checks the Mac descriptor', async () => {
    const box = setup()
    fs.writeFileSync(join(box.proj, 'older.txt'), 'fixture')
    box.named.add('~/proj/older.txt')
    hostPython(box.bin, [
        'if hasattr(fcntl, "F_GETPATH"): delattr(fcntl, "F_GETPATH")',
        'native = fcntl.fcntl',
        'mac = sys.platform == "darwin"',
        'sys.platform = "darwin"',
        'def recorded(fd, op, buffer):',
        '    assert op == 50',
        '    with open(os.environ["HOME"] + "/checked", "a") as log: log.write("checked")',
        '    if mac: return native(fd, op, buffer)',
        '    return os.fsencode(os.readlink("/proc/self/fd/" + str(fd)))',
        'fcntl.fcntl = recorded'
    ])
    const result = await box.read('older.txt')
    expect(result.ok && result.bytes.toString()).toBe('fixture')
    expect(fs.readFileSync(join(box.home, 'checked'), 'utf8')).toContain('checked')
})

test('T1796 denied descriptor access still checks roots and protected paths before unreadable', async () => {
    const box = setup()
    fs.mkdirSync(join(box.home, '.ssh'))
    fs.writeFileSync(join(box.home, '.ssh', 'notes'), 'fixture')
    fs.writeFileSync(join(box.proj, 'notes'), 'fixture')
    fs.symlinkSync('../.ssh/notes', join(box.proj, 'link'))
    hostPython(box.bin, [
        'sys.platform = "darwin"',
        'def denied(*args, **kwargs): raise PermissionError()',
        'os.open = denied'
    ])
    for (const [path, reason] of [
        ['/usr/bin/true', 'outside_roots'],
        ['~/.ssh/notes', 'protected'],
        ['~/proj/link', 'protected'],
        ['~/proj/notes', 'unreadable']
    ]) {
        box.named.add(path)
        expect.soft(await box.read(path), path).toEqual({ ok: false, reason })
    }
    expect(box.log().trim().split('\n')).toHaveLength(box.named.size)
})
