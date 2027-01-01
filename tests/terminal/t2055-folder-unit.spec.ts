import { expect, test } from '@playwright/test'
import { spawnSync } from 'child_process'
import { randomUUID } from 'crypto'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { gzipSync } from 'zlib'
import { remoteCodeCreate, remoteCodeResultProbe } from '../../src/main/RemoteCodeFolder'
import { remoteCodeCommand } from '../../src/shared/remoteCodeRun'
import { readerScript, readForeground } from '../../src/main/shellPrompt'
import { remoteInnerScript, remoteCodeFolder, shQuote } from '../../src/shared/remoteSession'
import { removeFolder } from './fixtures/remove-folder'

const code = { id: randomUUID(), owner: randomUUID(), commit: 'a'.repeat(40), excluded: [] }
const file = (path: string, text: string, executable = false) => ({ path, executable, oid: 'a'.repeat(40), size: Buffer.byteLength(text), text })
const files = [file("lib/a 'file'", 'source'), file('lib/$(touch outside)', 'literal'), file('run', '#!/bin/sh\n', true)]
function encode(rows: typeof files) {
    const header = rows.map(({ text, ...entry }) => entry)
    return gzipSync(JSON.stringify(header) + '\n' + rows.map(f => `${f.oid} blob ${f.size}\n${f.text}\n`).join(''))
}
const snapshot = encode(files)
let home: string, root: string, project: string

test.beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'send-code-'))
    root = join(home, '.climanager', 'work', code.id)
    project = join(root, 'project')
})
test.afterEach(() => removeFolder(home))

function shell(command: string, input?: Buffer) {
    return spawnSync('/bin/sh', ['-c', command], { cwd: home, input, encoding: 'utf8', timeout: 15_000, env: { HOME: home, TMUX_TMPDIR: home, PATH: '/usr/bin:/bin' } })
}
function create(input: Buffer = snapshot) {
    return shell(remoteCodeCreate(code), input)
}
function exitCode(marker: object | null = code) {
    const probe = remoteCodeResultProbe + '\nimport json, sys\nprint(code_exit(json.loads(sys.argv[1])))'
    return shell(`python3 -I -c ${shQuote(probe)} ${shQuote(JSON.stringify(marker))}`).stdout.trim()
}

test('T2055 creates a private snapshot without Git, with a completion marker and literal file names', () => {
    expect(create().stdout).toBe('created\n')
    expect(readFileSync(join(root, 'owner'), 'utf8')).toBe(code.owner + '\n')
    expect(statSync(root).mode & 0o777).toBe(0o700)
    expect(statSync(join(project, 'run')).mode & 0o777).toBe(0o700)
    expect(statSync(join(project, "lib/a 'file'")).mode & 0o777).toBe(0o600)
    expect(readFileSync(join(project, 'lib/$(touch outside)'), 'utf8')).toBe('literal')
    expect(existsSync(join(home, 'outside'))).toBe(false)
    expect(existsSync(join(project, '.git'))).toBe(false)
    writeFileSync(join(project, 'run'), 'edited')
    expect(create().status).not.toBe(0)
    expect(readFileSync(join(project, 'run'), 'utf8')).toBe('edited')
})

test('T2055 interrupted streams and invalid snapshots never publish the marker', () => {
    for (const invalid of [
        snapshot.subarray(0, -1), snapshot.subarray(0, 12), gzipSync('{'),
        ...['../outside', join(home, 'outside'), '.git/config', 'lib/../bad', 'a//b'].map((p) => encode([file(p, 'bad')])),
        encode([...files, files[0]]), encode([...files, file('lib', 'collision')]), encode([...files, file('run/child', 'collision')])
    ]) {
        const id = randomUUID()
        expect(shell(remoteCodeCreate({ ...code, id }), invalid).status).not.toBe(0)
        expect(existsSync(join(root, '..', id, 'owner'))).toBe(false)
        expect(existsSync(join(home, 'outside'))).toBe(false)
    }
    expect(create(encode([...files, file('z'.repeat(300), 'bad')])).status).not.toBe(0)
    expect(existsSync(join(root, 'owner'))).toBe(false)
    expect(create().status).not.toBe(0)
})

test('T2055 refuses existing directories, hostile session ids and symlinked parents', () => {
    for (const invalid of [{ ...code, id: '..' }, { ...code, id: 'x; touch outside' }, { ...code, owner: '' }]) {
        expect(shell(remoteCodeCreate(invalid), snapshot).status).not.toBe(0)
    }
    const outside = join(home, 'outside')
    expect(existsSync(outside)).toBe(false)
    mkdirSync(outside)
    symlinkSync(outside, join(home, '.climanager'))
    expect(create().status).not.toBe(0)
    expect(existsSync(join(outside, 'work'))).toBe(false)
    rmSync(join(home, '.climanager'))
    mkdirSync(root, { recursive: true })
    expect(create().status).not.toBe(0)
    expect(existsSync(project)).toBe(false)
})

test('T2055 only reads a completed session’s own exit status', () => {
    expect(create().stdout).toBe('created\n')
    expect(exitCode()).toBe('None')
    for (const value of ['-1', '256', '0\n1', 'bad']) {
        writeFileSync(join(root, 'exit'), value)
        expect(exitCode()).toBe('None')
    }
    for (const value of [0, 1, 255]) {
        writeFileSync(join(root, 'exit'), value + '\n')
        expect(exitCode()).toBe(String(value))
    }
    for (const marker of [null, {}, { ...code, id: '..' }, { ...code, owner: randomUUID() }]) expect(exitCode(marker)).toBe('None')
    linkSync(join(root, 'exit'), join(home, 'alias'))
    expect(exitCode()).toBe('None')
    rmSync(join(home, 'alias'))
    rmSync(join(root, 'owner'))
    expect(exitCode()).toBe('None')
})

test('T2055 rejects links at every session path component, including the marker and result', () => {
    expect(create().stdout).toBe('created\n')
    writeFileSync(join(root, 'exit'), '0\n')
    for (const target of [join(root, 'exit'), join(root, 'owner'), project, root, join(home, '.climanager', 'work'), join(home, '.climanager')]) {
        renameSync(target, target + '-saved')
        symlinkSync(target + '-saved', target)
        expect(exitCode()).toBe('None')
        rmSync(target)
        renameSync(target + '-saved', target)
    }
    expect(exitCode()).toBe('0')
})

test('T2055 a missing marker explains the failure outside the pane and starts no command', () => {
    expect(create().status).toBe(0)
    renameSync(join(root, 'owner'), join(root, 'missing'))
    const launch = remoteInnerScript({ code, command: 'echo run', host: 'test', cwd: remoteCodeFolder(code.id) }, code.id)
    const result = shell(launch)
    expect(result.stdout).toContain('Cannot verify the project folder.')
    expect(result.status).not.toBe(0)
    expect(existsSync(join(root, 'started'))).toBe(false)
})

test.describe('T2055 in a private tmux server', () => {
    test.skip(spawnSync('tmux', ['-V']).status !== 0, 'Requires tmux')
    function tmux(...args: string[]) {
        const result = spawnSync('tmux', ['-S', join(home, 'tmux.sock'), '-f', '/dev/null', ...args], {
            cwd: home, encoding: 'utf8', timeout: 5000,
            env: { HOME: home, SHELL: '/bin/bash', LANG: 'en_US.UTF-8', PATH: process.env.PATH }
        })
        expect(result.status, result.stderr).toBe(0)
        return result.stdout
    }
    const screen = () => tmux('capture-pane', '-p')
    const log = () => existsSync(join(root, 'run.log')) ? readFileSync(join(root, 'run.log'), 'utf8').replace(/\r/g, '') : ''
    const start = (command: string) => tmux('new-session', '-d', '-x', '120', '-y', '40', `stty iutf8; ${remoteCodeCommand(code, command, shQuote)}; exec /bin/sh`)
    const stop = () => spawnSync('tmux', ['-S', join(home, 'tmux.sock'), 'kill-server'])
    test.beforeEach(() => { expect(create().status).toBe(0) })
    test.afterEach(() => { stop() })

    test('an existing log link never receives output', async () => {
        const original = join(home, 'other')
        writeFileSync(original, 'untouched')
        symlinkSync(original, join(root, 'run.log'))
        start('echo started > count')
        await expect.poll(() => existsSync(join(root, 'started'))).toBe(true)
        await expect.poll(() => spawnSync('tmux', ['-S', join(home, 'tmux.sock'), 'has-session']).status).not.toBe(0)
        expect(readFileSync(original, 'utf8')).toBe('untouched')
        expect(existsSync(join(project, 'count'))).toBe(false)
    })

    test('a replacement pane replays the result without repeating the command', async () => {
        for (let n = 0; n < 2; n++) {
            start("echo run >> count; echo 'token count: 4'; printf done; exit 7")
            await expect.poll(screen).toMatch(/^Finished · exit 7/m)
            await expect.poll(log).toContain('token count: 4\ndone\nFinished · exit 7')
            stop()
        }
        expect(readFileSync(join(project, 'count'), 'utf8')).toBe('run\n')
        expect(statSync(join(root, 'run.log')).mode & 0o777).toBe(0o600)
    })

    for (const [kind, contents] of [['an empty', ''], ['a non-numeric', 'interrupted\n']]) {
        test(`reconnecting with ${kind} exit file leaves a shell without repeating the command`, async () => {
            const command = 'echo run >> count'
            start(command)
            await expect.poll(log).toContain('Finished · exit 0')
            stop()
            writeFileSync(join(root, 'exit'), contents)
            start(command)
            await expect.poll(screen).toContain('No recorded result')
            tmux('send-keys', 'echo $((123 + 456))', 'Enter')
            await expect.poll(screen).toContain('579')
            expect(readFileSync(join(project, 'count'), 'utf8')).toBe('run\n')
            expect(exitCode()).toBe('None')
        })
    }

    test('closing a running command keeps its short log and a restart offers a shell', async () => {
        const command = 'echo run >> count; echo first-step; sleep 60'
        start(command)
        await expect.poll(screen).toContain('first-step')
        await expect.poll(log).toContain('first-step')
        tmux('kill-session')
        expect(log()).toContain('first-step')
        start(command)
        await expect.poll(screen).toContain('No recorded result')
        tmux('send-keys', 'echo $((123 + 456))', 'Enter')
        await expect.poll(screen).toContain('579')
        expect(readFileSync(join(project, 'count'), 'utf8')).toBe('run\n')
        expect(exitCode()).toBe('None')
    })

    test('pipefail sees SIGPIPE and the log includes every line through Finished', async () => {
        start('seq 1 30000; echo last-line; set -o pipefail; yes | head -n 1')
        await expect.poll(log).toContain('Finished · exit 141')
        expect(log().split('\n').slice(0, 30002)).toEqual([...Array.from({ length: 30000 }, (_, n) => String(n + 1)), 'last-line', 'y'])
        expect(exitCode()).toBe('141')
    })

    test('the foreground reader recognizes an interactive shell left by a command', async () => {
        start('exec bash --norc -i')
        await expect.poll(() => {
            const pid = Number(tmux('display-message', '-p', '#{pane_pid}'))
            return readForeground(shell(readerScript({ pid }, 'CHECK')!).stdout, 'CHECK')
        }).toBe('shell')
    })

    test('one Backspace erases a whole Hangul syllable in a line read', async () => {
        start('echo ready; read line; printf %s "$line" > answer')
        await expect.poll(screen).toContain('ready')
        tmux('send-keys', '한글', 'BSpace', 'Enter')
        await expect.poll(screen).toContain('Finished · exit 0')
        expect(readFileSync(join(project, 'answer'), 'utf8')).toBe('한')
    })

    for (const name of ['zsh', 'bash', 'dash']) {
        const path = '/bin/' + name
        for (const [signal, command, key, status] of [
            ['INT', 'echo ready; exec sleep 30', '03', 130],
            ['QUIT', 'echo ready; exec sleep 30', '1c', 131],
            ['TERM', 'kill -TERM 0', '', 143],
            // Some shells finish the EXIT trap with the original status, others die from its TERM.
            ['EXIT trap', 'trap "kill 0" EXIT', '', '(0|143)']
        ] as const) {
            test(`${name} ${signal} records the result and leaves a shell`, async () => {
                test.skip(!existsSync(path), 'Requires ' + name)
                // Only signal the new pane's own foreground group.
                tmux('new-session', '-d', '-x', '120', path, '-c',
                    `export SHELL=${path}; ulimit -c 0; ${remoteCodeCommand(code, command, shQuote)}; exec "$SHELL" -i`)
                if (key) {
                    await expect.poll(screen).toContain('ready')
                    tmux('send-keys', '-H', key)
                }
                await expect.poll(screen).toMatch(new RegExp(`Finished · exit ${status} ·`))
                const result = exitCode()
                expect(result).toMatch(new RegExp(`^${status}$`))
                await expect.poll(log).toContain('Finished · exit ' + result + ' ·')
                tmux('send-keys', 'echo $((123 + 456))', 'Enter')
                await expect.poll(screen).toContain('579')
            })
        }
    }

    test('pane size follows resizes and Ctrl-C leaves a shell', async () => {
        start('stty size; read line; stty size; echo last-line; exec sleep 30')
        await expect.poll(screen).toContain('40 120')
        tmux('resize-window', '-x', '90', '-y', '30')
        tmux('send-keys', 'Enter')
        await expect.poll(screen).toContain('30 90')
        tmux('send-keys', 'C-c')
        await expect.poll(screen).toContain('Finished · exit 130')
        expect(exitCode()).toBe('130')
        expect(log()).toContain('last-line')
        tmux('send-keys', 'echo $((123 + 456))', 'Enter')
        await expect.poll(screen).toContain('579')
    })
})
