import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseRemoteHostCheck, remoteHostCheckScript } from '../../src/main/RemoteHostCheck'

const hosts = require('../../scripts/update-hosts.cjs')
const product = 'T1725 Product'

function host(home: string, plutil: string) {
    const bin = path.join(home, 'bin')
    const app = path.join(home, 'Applications', product + '.app', 'Contents', 'MacOS')
    mkdirSync(bin, { recursive: true })
    mkdirSync(app, { recursive: true })
    // a bundle with no Info.plist: PlistBuddy says so on stdout
    mkdirSync(path.join(home, 'Applications', 'CLI Manager.app'), { recursive: true })
    const executable = (file: string, body: string) => writeFileSync(file, '#!/bin/sh\n' + body + '\n', { mode: 0o755 })
    executable(path.join(bin, 'plutil'), plutil)
    executable(path.join(bin, 'ioreg'), 'exit 0')
    executable(path.join(bin, 'ps'), 'exit 0')
    executable(path.join(app, product), 'echo no-daemon')
    const run = (script: string) => execFileSync('/bin/sh', ['-s'], {
        input: script, encoding: 'utf8', env: { HOME: home, PATH: bin + ':/usr/bin:/bin' }
    })
    return {
        probe: hosts.parseReport(run(hosts.probeScript().replace('/Applications/CLI Manager.app', path.join(home, 'missing.app')))),
        check: parseRemoteHostCheck(run(remoteHostCheckScript(product)))
    }
}

for (const stream of ['stdout', 'stderr']) {
    test(`T1725 a failed plutil writing to ${stream} supplies no setting, daemon or version`, ({}, info) => {
        const { probe, check } = host(info.outputPath('home'), `echo "missing key $2" ${stream === 'stderr' ? '>&2' : ''}\nexit 1`)
        expect.soft(probe).toMatchObject({ version: '', keep: '', daemonPid: '', daemonProtocol: '', daemonAlive: '0' })
        expect(check).toMatchObject({ cliManager: '?', cliManagerSessions: 'no-daemon' })
    })
}

test('T1725 successful reads keep their values', ({}, info) => {
    const { probe, check } = host(info.outputPath('home'), `case "$2" in
        settings.keepSessionsAcrossRestarts) echo true ;;
        pid) echo ${process.pid} ;;
        protocol) echo 3 ;;
        CFBundleShortVersionString) echo 1.63.0 ;;
        *) exit 1 ;;
    esac`)
    expect(probe).toMatchObject({ keep: 'true', daemonPid: String(process.pid), daemonProtocol: '3', daemonAlive: '1' })
    expect(check).toMatchObject({ cliManager: '1.63.0', cliManagerSessions: 'no-daemon' })
})
