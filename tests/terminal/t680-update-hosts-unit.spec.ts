import { test, expect } from '@playwright/test'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

/**
 * T680 — scripts/update-hosts.cjs (decision 2026-12-19: we update the connected Macs ourselves).
 * Electron-free. A fake ssh (fixtures/fake-update-ssh.cjs) answers each step and logs what was sent,
 * so the tests read the order of steps, which refusals stop before anything is written, and which
 * pid the restart step kills.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const hosts = require('../../scripts/update-hosts.cjs')

const FAKE_SSH = path.join(__dirname, 'fixtures', 'fake-update-ssh.cjs')
const APP = '/Applications/CLI Manager.app'
const BIN = `${APP}/Contents/MacOS/CLI Manager`
const S = hosts.SENTINEL as string

/** `ps -axww -o pid=,args=` on a host running the app — shapes copied from a real Mac (2026-12-19), home renamed. */
const PS = [
    ` 4487 ${BIN} ${APP}/Contents/Resources/app.asar/out/main/ptyDaemon.js`,
    `22218 ${APP}/Contents/Frameworks/CLI Manager Helper (Renderer).app/Contents/MacOS/CLI Manager Helper (Renderer) --type=renderer`,
    `53465 ${BIN}`,
    `53468 ${APP}/Contents/Frameworks/CLI Manager Helper (GPU).app/Contents/MacOS/CLI Manager Helper (GPU) --type=gpu-process`,
    `53551 ${BIN} /Users/me/skills/auth-queue/plugin/server.mjs`,
    `53600 ${BIN} ${APP}/Contents/Resources/app.asar/out/main/ptyDaemonBridge.js`
]

function probeOut(over: Record<string, string> = {}, ps = PS): string {
    const fields = { app: APP, arch: 'arm64', uuid: 'HOST-UUID', version: '1.53.0', keep: 'true', daemonPid: '4487', daemonProtocol: '3', daemonAlive: '1', ...over }
    return [`last login: noise`, S, ...Object.entries(fields).map(([k, v]) => `${k}=${v}`), ...ps.map((l) => `ps=${l}`)].join('\n') + '\n'
}

const STAGED = `${S}\nspctl=${APP}: accepted source=Notarized Developer ID origin=Developer ID Application: X\nstaged=/h/.climanager/app-updates/d/new/CLI Manager.app\ndir=/h/d\n`
const RESTARTED = `${S}\nkilled=53465\nrollback=/h/.climanager/app-updates/d/old/CLI Manager.app\n`
const AFTER_PS = PS.map((l) => l.replace('53465 ', '60001 '))

type Answers = Record<string, Record<string, { stdout?: string; status?: number }[]>>

function harness(scenario: Answers, api: Partial<Record<string, unknown>> = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't680-'))
    const log = path.join(dir, 'ssh.log')
    fs.writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify(scenario))
    const env = { UPDATE_HOSTS_SSH: FAKE_SSH, FAKE_SSH_LOG: log, FAKE_SSH_SCENARIO: path.join(dir, 'scenario.json') }
    const lines: string[] = []
    const apiCalls: string[] = []
    const hostList = api.hosts ?? [
        { name: 'Mac mini', destination: 'mini-a', enabled: true, runsCliManager: true },
        { name: 'Mac mini · second account', destination: 'mini-a', enabled: true, runsCliManager: true },
        { name: 'Spark', destination: 'spark', enabled: true, runsCliManager: false },
        { name: 'Old box', destination: 'old-box', enabled: false, runsCliManager: true }
    ]
    const sessions = (api.sessions as number[] | undefined) ?? [3, 3]
    let sessionReads = 0
    const deps = {
        ssh: (destination: string, script: string, timeoutMs: number) => hosts.sshRun(destination, script, timeoutMs, { ...process.env, ...env }),
        api: async (method: string, p: string) => {
            apiCalls.push(`${method} ${p}`)
            if (p === '/v1/hosts') return { hosts: hostList }
            if (p.endsWith('/check')) return api.check ?? { check: { connected: true, cliManager: '1.54.0', cliManagerSessions: 'ok' } }
            if (p.includes('/api/v1/sessions')) return Array.from({ length: sessions[Math.min(sessionReads++, sessions.length - 1)] }, (_, i) => ({ id: `s${i}` }))
            throw new Error(`unexpected ${p}`)
        },
        protocolAt: (version: string) => ((api.protocols as Record<string, number | null> | undefined) ?? { '1.53.0': 3, '1.54.0': 3 })[version] ?? null,
        localUuid: () => 'LOCAL-UUID',
        releaseExists: async () => api.releaseExists ?? true,
        sleep: async () => {},
        now: () => new Date('2026-12-19T01:02:03Z'),
        log: (line: string) => lines.push(line)
    }
    const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
    return { deps, calls, output: () => lines.join('\n'), apiCalls }
}

const happy: Answers = {
    'mini-a': {
        probe: [{ stdout: probeOut() }, { stdout: probeOut({ version: '1.54.0' }, AFTER_PS) }],
        stage: [{ stdout: STAGED }],
        restart: [{ stdout: RESTARTED }]
    }
}

test('main pid: only the process whose argv is exactly the app executable', () => {
    expect(hosts.mainPids(PS, APP)).toEqual([53465])
    expect(hosts.mainPids(PS.filter((l) => !l.startsWith('53465')), APP)).toEqual([])
    expect(hosts.mainPids([...PS, `70000 ${BIN}`], APP)).toEqual([53465, 70000])
    expect(hosts.mainPids([`53465 ${BIN}`], `${'/Users/me'}/Applications/CLI Manager.app`)).toEqual([])
})

test('targets: turned on, runs CLI Manager, one row per machine; --host by name or destination', () => {
    const list = [
        { name: 'Mac mini', destination: 'mini-a', enabled: true, runsCliManager: true },
        { name: 'Mac mini · second', destination: 'mini-a', enabled: true, runsCliManager: true },
        { name: 'June', destination: 'mini-b', enabled: true, runsCliManager: true },
        { name: 'Spark', destination: 'spark', enabled: true, runsCliManager: false },
        { name: 'Off', destination: 'off', enabled: false, runsCliManager: true }
    ]
    expect(hosts.pickTargets(list).map((t: { destination: string }) => t.destination)).toEqual(['mini-a', 'mini-b'])
    expect(hosts.pickTargets(list, 'mac mini · second').map((t: { name: string }) => t.name)).toEqual(['Mac mini'])
    expect(hosts.pickTargets(list, 'mini-b').map((t: { name: string }) => t.name)).toEqual(['June'])
    expect(hosts.pickTargets(list, 'Spark')).toEqual([])
})

test('report parsing, protocol constant, destinations, DMG url', () => {
    const report = hosts.parseReport(probeOut())
    expect(report.version).toBe('1.53.0')
    expect(report.ps).toHaveLength(PS.length)
    expect(hosts.parseReport('no sentinel here')).toBeNull()
    expect(hosts.protocolFromSource('export const PTY_DAEMON_PROTOCOL = 3\n')).toBe(3)
    expect(hosts.protocolFromSource('nothing')).toBeNull()
    expect(hosts.protocolFromSource(fs.readFileSync(path.join(__dirname, '../../src/main/ptyDaemon/protocol.ts'), 'utf-8'))).toEqual(expect.any(Number))
    for (const ok of ['macmini-company', 'me@host', 'ssh://me@host:2222']) expect(hosts.isSafeDestination(ok)).toBe(true)
    for (const bad of ['-oProxyCommand=x', 'a;b', 'a b', '$(x)', '']) expect(hosts.isSafeDestination(bad)).toBe(false)
    expect(hosts.dmgUrl('1.54.0', 'arm64')).toBe('https://github.com/woorichicken/CLI_manager/releases/download/v1.54.0/cli-manager-1.54.0-arm64.dmg')
    expect(hosts.dmgUrl('1.54.0', 'x86_64')).toMatch(/-x64\.dmg$/)
})

test('decide: refusals are closed — unknown means stop', () => {
    const base = { version: '1.54.0', protocols: { from: 3, to: 3 }, localUuid: 'L', sessions: 2, allowSessionLoss: false }
    const p = (over: Record<string, string> = {}, ps = PS) => hosts.parseReport(probeOut(over, ps))
    expect(hosts.decide(p(), base)).toEqual({ action: 'update', reason: null, mainPid: 53465 })
    expect(hosts.decide(null, base).reason).toBe('unreachable')
    expect(hosts.decide(p({ uuid: 'L' }), base)).toEqual({ action: 'skip', reason: 'this_mac' })
    expect(hosts.decide(p({ version: '1.54.0' }), base)).toEqual({ action: 'skip', reason: 'current' })
    expect(hosts.decide(p({ app: '-' }), base).reason).toBe('app_missing')
    expect(hosts.decide(p({ version: '' }), base).reason).toBe('version_unknown')
    expect(hosts.decide(p({ arch: 'i386' }), base).reason).toBe('arch_unknown')
    expect(hosts.decide(p({}, PS.filter((l) => !l.startsWith('53465'))), base).reason).toBe('app_not_running')
    expect(hosts.decide(p({}, [...PS, `70000 ${BIN}`]), base).reason).toBe('app_ambiguous')
    expect(hosts.decide(p({ keep: 'false' }), base).reason).toBe('keep_off')
    expect(hosts.decide(p({ keep: '' }), base).reason).toBe('keep_off')
    expect(hosts.decide(p(), { ...base, protocols: { from: null, to: 3 } }).reason).toBe('protocol_unknown')
    expect(hosts.decide(p(), { ...base, protocols: { from: 3, to: 4 } }).reason).toBe('protocol_changed')
    expect(hosts.decide(p({ daemonProtocol: '2' }), base).reason).toBe('daemon_protocol')
    expect(hosts.decide(p({ daemonAlive: '0' }), base).reason).toBe('no_daemon')
    expect(hosts.decide(p({ daemonAlive: '0' }), { ...base, sessions: null }).reason).toBe('no_daemon')
    expect(hosts.decide(p({ daemonAlive: '0' }), { ...base, sessions: 0 }).action).toBe('update')
    for (const reason of ['keep_off', 'protocol_changed']) {
        const probe = reason === 'keep_off' ? p({ keep: 'false' }) : p()
        const opts = reason === 'keep_off' ? base : { ...base, protocols: { from: 3, to: 4 } }
        expect(hosts.decide(probe, { ...opts, allowSessionLoss: true })).toEqual({ action: 'update', reason, mainPid: 53465 })
    }
    expect(hosts.decide(p({}, [...PS, `70000 ${BIN}`]), { ...base, allowSessionLoss: true }).action).toBe('stop')
})

test('the generated scripts parse under /bin/sh and the probe reads a real bundle and settings', () => {
    for (const script of [
        hosts.probeScript(),
        hosts.stageScript({ version: '1.54.0', url: 'https://example.invalid/x.dmg', dir: '1.54.0-x' }),
        hosts.restartScript({ app: APP, dir: '1.54.0-x', mainPid: 53465 })
    ]) {
        const result = spawnSync('/bin/sh', ['-n'], { input: script, encoding: 'utf-8' })
        expect(result.status, result.stderr).toBe(0)
    }

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 't680-home-'))
    const bundle = path.join(home, 'Applications', 'CLI Manager.app', 'Contents')
    fs.mkdirSync(bundle, { recursive: true })
    fs.writeFileSync(path.join(bundle, 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>9.8.7</string></dict></plist>\n')
    const userData = path.join(home, 'Library', 'Application Support', 'CLI Manager')
    fs.mkdirSync(path.join(userData, 'pty-daemon'), { recursive: true })
    fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ settings: { keepSessionsAcrossRestarts: true } }))
    fs.writeFileSync(path.join(userData, 'pty-daemon', 'daemon.identity'), JSON.stringify({ pid: process.pid, protocol: 3, startedAtMs: 1 }))
    const run = spawnSync('/bin/sh', ['-s'], { input: hosts.probeScript(), encoding: 'utf-8', env: { ...process.env, HOME: home } })
    const report = hosts.parseReport(run.stdout)
    expect(report.keep).toBe('true')
    expect(report.daemonPid).toBe(String(process.pid))
    expect(report.daemonProtocol).toBe('3')
    expect(report.daemonAlive).toBe('1')
    expect(report.arch).toBe(os.arch() === 'arm64' ? 'arm64' : 'x86_64')
    if (!fs.existsSync(APP)) {
        expect(report.app).toBe(path.join(home, 'Applications', 'CLI Manager.app'))
        expect(report.version).toBe('9.8.7')
    }
    fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ settings: {} }))
    expect(hosts.parseReport(spawnSync('/bin/sh', ['-s'], { input: hosts.probeScript(), encoding: 'utf-8', env: { ...process.env, HOME: home } }).stdout).keep).toBe('')
})

test('update: probe → stage → restart → probe, once per machine, killing only the main pid', async () => {
    const h = harness(happy)
    const code = await hosts.main(['--version', '1.54.0'], h.deps)
    const calls = h.calls()
    expect(code, h.output()).toBe(0)
    expect(calls.map((c: { step: string }) => c.step)).toEqual(['probe', 'stage', 'restart', 'probe'])
    expect(new Set(calls.map((c: { destination: string }) => c.destination))).toEqual(new Set(['mini-a']))
    expect(calls[0].argv.slice(0, 2)).toEqual(['-o', 'IdentitiesOnly=yes'])
    expect(calls[0].argv).toContain('BatchMode=yes')
    expect(calls[0].argv.slice(-3)).toEqual(['--', 'mini-a', '/bin/sh -s'])

    const restart = calls[2].script as string
    expect(restart).toContain('PID=53465')
    expect(restart).toContain('kill -9 "$PID"')
    for (const other of ['4487', '22218', '53468', '53551', '53600']) expect(restart).not.toContain(other)
    expect(restart).not.toMatch(/launchctl|osascript|quit/i)
    expect(restart).toContain('open -a "$A"')
    expect(restart.indexOf('mv "$A" "$D/old/$APP"')).toBeLessThan(restart.indexOf('kill -9'))

    const stage = calls[1].script as string
    expect(stage).toContain('https://github.com/woorichicken/CLI_manager/releases/download/v1.54.0/cli-manager-1.54.0-arm64.dmg')
    expect(stage).toContain('spctl -a -vv')
    expect(stage).toContain("'source=Notarized Developer ID'")
    expect(stage).toContain('1.54.0-20261219T010203')

    expect(h.apiCalls).toContain('POST /v1/hosts/Mac%20mini/check')
    expect(h.output()).toMatch(/Mac mini \(mini-a\)\s+1\.53\.0\s+1\.54\.0\s+3 → 3\s+updated\s+\/h\/\.climanager\/app-updates\/d\/old\/CLI Manager\.app/)
    expect(h.output()).toContain('DONE — v1.54.0.')
})

test('--check probes only and writes nothing', async () => {
    const h = harness(happy)
    expect(await hosts.main(['--check', '--version', '1.54.0'], h.deps)).toBe(0)
    expect(h.calls().map((c: { step: string }) => c.step)).toEqual(['probe'])
    expect(h.calls()[0].script).not.toMatch(/\b(mv|mkdir|rm|curl|kill -9|hdiutil|ditto|open)\b/)
    expect(h.output()).toContain('would update — kill pid 53465')
    expect(h.output()).toContain('--check: nothing was changed on any host.')
})

for (const [name, answers, api, reason] of [
    ['keep off', { probe: [{ stdout: probeOut({ keep: 'false' }) }] }, {}, 'Keep Sessions Across Restarts is off'],
    ['protocol changed', { probe: [{ stdout: probeOut() }] }, { protocols: { '1.53.0': 3, '1.54.0': 4 } }, 'PTY_DAEMON_PROTOCOL changed'],
    ['protocol unreadable', { probe: [{ stdout: probeOut() }] }, { protocols: { '1.54.0': 3 } }, 'could not read PTY_DAEMON_PROTOCOL'],
    ['two main processes', { probe: [{ stdout: probeOut({}, [...PS, `70000 ${BIN}`]) }] }, {}, 'more than one app main process'],
    ['ssh fails', { probe: [{ stdout: '', status: 255 }] }, {}, 'ssh failed']
] as const) {
    test(`stops before writing anything: ${name}`, async () => {
        const h = harness({ 'mini-a': answers as unknown as Answers[string] }, api)
        expect(await hosts.main(['--version', '1.54.0'], h.deps)).toBe(1)
        expect(h.calls().map((c: { step: string }) => c.step)).toEqual(['probe'])
        expect(h.output()).toContain(reason)
    })
}

test('not notarized: stage refuses, restart never runs', async () => {
    const notNotarized = `${S}\nerror=not_notarized\ndetail=${APP}: rejected source=Unnotarized Developer ID\n`
    const h = harness({ 'mini-a': { probe: [{ stdout: probeOut() }], stage: [{ stdout: notNotarized }] } })
    expect(await hosts.main(['--version', '1.54.0'], h.deps)).toBe(1)
    expect(h.calls().map((c: { step: string }) => c.step)).toEqual(['probe', 'stage'])
    expect(h.output()).toContain('did not report "source=Notarized Developer ID"')

    const lying = STAGED.replace('source=Notarized Developer ID', 'source=Developer ID')
    const h2 = harness({ 'mini-a': { probe: [{ stdout: probeOut() }], stage: [{ stdout: lying }] } })
    expect(await hosts.main(['--version', '1.54.0'], h2.deps)).toBe(1)
    expect(h2.calls().map((c: { step: string }) => c.step)).toEqual(['probe', 'stage'])
})

test('restart step that put the old app back is reported, not retried', async () => {
    const h = harness({ 'mini-a': { probe: [{ stdout: probeOut() }], stage: [{ stdout: STAGED }], restart: [{ stdout: `${S}\nerror=pid_changed\n` }] } })
    expect(await hosts.main(['--version', '1.54.0'], h.deps)).toBe(1)
    expect(h.calls().map((c: { step: string }) => c.step)).toEqual(['probe', 'stage', 'restart'])
    expect(h.output()).toContain('the old app was put back, nothing killed')
})

test('verify: dropped sessions or a restarted daemon is a failure to check by hand', async () => {
    const h = harness(happy, { sessions: [3, 1] })
    expect(await hosts.main(['--version', '1.54.0'], h.deps)).toBe(1)
    expect(h.output()).toContain('check by hand: sessions dropped')

    const daemonGone = { 'mini-a': { ...happy['mini-a'], probe: [{ stdout: probeOut() }, { stdout: probeOut({ version: '1.54.0', daemonPid: '9999' }, AFTER_PS) }] } }
    const h2 = harness(daemonGone)
    expect(await hosts.main(['--version', '1.54.0'], h2.deps)).toBe(1)
    expect(h2.output()).toContain('terminal daemon restarted')

    const notReady = harness(happy, { check: { check: { connected: true, cliManager: '1.54.0', cliManagerSessions: 'no-app' } } })
    expect(await hosts.main(['--version', '1.54.0'], notReady.deps)).toBe(1)
    expect(notReady.output()).toContain('bridge not ready')
})

test('already current and this Mac are skipped; a missing release stops before any ssh', async () => {
    const h = harness({ 'mini-a': { probe: [{ stdout: probeOut({ version: '1.54.0' }) }] } })
    expect(await hosts.main(['--version', '1.54.0'], h.deps)).toBe(0)
    expect(h.output()).toContain('skipped: already on this version')

    const self = harness({ 'mini-a': { probe: [{ stdout: probeOut({ uuid: 'LOCAL-UUID' }) }] } })
    expect(await hosts.main(['--version', '1.54.0'], self.deps)).toBe(0)
    expect(self.calls().map((c: { step: string }) => c.step)).toEqual(['probe'])
    expect(self.output()).toContain('this is the Mac running the script')

    const missing = harness(happy, { releaseExists: false })
    expect(await hosts.main(['--version', '1.54.0'], missing.deps)).toBe(1)
    expect(missing.calls()).toEqual([])
})
