import { test, expect } from '@playwright/test'
import { rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { CHECK_SENTINEL, checkRemoteHost, parseRemoteHostCheck } from '../../src/main/RemoteHostCheck'
import { sandbox } from './fixtures/fake-ssh-host'

test('T2054 the login shell answers in one ssh, with disk space on the home volume', async () => {
    const box = sandbox()
    try {
        const stub = (name: string, body: string) => writeFileSync(join(box.bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 })
        stub('uname', 'echo Linux')
        stub('nproc', 'echo 3')
        stub('df', '[ "$2" = "$HOME" ] && printf "header\\nvolume 100 75 25 75%% /\\n"')
        stub('git', 'echo "git version 2.41"')
        stub('apt-get', 'echo "unexpected install" >&2; exit 1')
        const result = await checkRemoteHost('worker', { sshBinary: join(box.bin, 'ssh') })
        expect(result).toMatchObject({ connected: true, system: { os: 'Linux', cores: 3, freeDiskBytes: 25 * 1024 }, git: 'git version 2.41' })
        expect(result.installCommands).not.toHaveProperty('git')
        expect(result.installCommands).not.toHaveProperty('tmux')
    } finally {
        rmSync(box.root, { recursive: true, force: true })
    }
})

test('T2054 only confirmed missing Linux tools get local install commands', () => {
    const answer = (...lines: string[]) => parseRemoteHostCheck([CHECK_SENTINEL, ...lines].join('\n'), true)
    const system = ['system=Linux', 'distribution=Ubuntu 24.04', 'cores=1', 'memoryKiB=0', 'freeDiskKiB=0']
    expect(answer(...system, 'packageManager=apt-get', 'tmux=-', 'git=-')).toMatchObject({
        system: { os: 'Linux', name: 'Ubuntu 24.04', cores: 1, freeDiskBytes: 0 },
        installCommands: { git: 'sudo apt-get install git', tmux: 'sudo apt-get install tmux' }
    })
    expect(answer(...system, 'root=yes', 'packageManager=apk', 'git=-')?.installCommands).toEqual({ git: 'apk add git' })
    expect(answer(...system, 'packageManager=dnf', 'git=-')?.installCommands).toEqual({ git: 'sudo dnf install git' })
    expect(answer(...system, 'packageManager=apt-get; echo fake', 'git=-')?.installCommands).toBeUndefined()
    expect(answer(...system, 'packageManager=apt-get', 'git=')?.installCommands).toBeUndefined()
    expect(answer('system=Linux', 'cores=1.5', 'memoryKiB=-1', 'freeDiskKiB=999999999999999999')?.system).toEqual({ os: 'Linux', name: 'Linux' })
    expect(answer('system=Darwin', 'packageManager=apt-get', 'git=-')).not.toHaveProperty('system')
    expect(answer('system=Darwin', 'git=-')).not.toHaveProperty('git')
})
