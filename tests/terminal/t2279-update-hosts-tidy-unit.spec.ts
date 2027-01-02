import { test, expect } from '@playwright/test'
import { spawn, spawnSync, type ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

/**
 * T2279 — scripts/update-hosts.cjs clears the folders of past updates on a host (the person, 2027-01-02:
 * keep the version in use and the one to go back to). Electron-free: a fake ssh for the order of the
 * steps, and the tidy script itself under /bin/sh in a temporary home — with a fake lsof for the answers
 * that cannot be trusted, and with the real /usr/sbin/lsof for what it must recognise.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const hosts = require('../../scripts/update-hosts.cjs')

const FAKE_SSH = path.join(__dirname, 'fixtures', 'fake-update-ssh.cjs')
const APP = '/Applications/CLI Manager.app'
const S = hosts.SENTINEL as string
const DIR = '1.54.0-20261219T010203'

type Answer = { stdout?: string; status?: number }

function probeOut(version: string, mainPid: number): string {
    return [S, `app=${APP}`, 'arch=arm64', 'uuid=HOST', `version=${version}`, 'keep=true', 'daemonPid=4487', 'daemonProtocol=3', 'daemonAlive=1', `ps=${mainPid} ${APP}/Contents/MacOS/CLI Manager`].join('\n') + '\n'
}

const STAGED = `${S}\nspctl=accepted source=Notarized Developer ID\n`
const RESTARTED = `${S}\nkilled=53465\nrollback=/h/old/CLI Manager.app\n`

async function run(answers: Record<string, Answer[]>, { argv = [] as string[], sessions = [3, 3] as (number | null)[] } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2279-'))
    const log = path.join(dir, 'ssh.log')
    const scenario = path.join(dir, 'scenario.json')
    const steps = { probe: [{ stdout: probeOut('1.53.0', 53465) }, { stdout: probeOut('1.54.0', 60001) }], stage: [{ stdout: STAGED }], restart: [{ stdout: RESTARTED }], ...answers }
    fs.writeFileSync(scenario, JSON.stringify({ 'mini-a': steps }))
    const lines: string[] = []
    let reads = 0
    const code = await hosts.main(['--version', '1.54.0', ...argv], {
        ssh: (destination: string, script: string, timeoutMs: number) =>
            hosts.sshRun(destination, script, timeoutMs, { ...process.env, UPDATE_HOSTS_SSH: FAKE_SSH, FAKE_SSH_LOG: log, FAKE_SSH_SCENARIO: scenario }),
        api: async (_method: string, p: string) => {
            if (p === '/v1/hosts') return { hosts: [{ name: 'Mac mini', destination: 'mini-a', enabled: true, runsCliManager: true }] }
            if (p.endsWith('/health')) return { version: '1.54.0' }
            if (p.endsWith('/check')) return { check: { cliManager: '1.54.0', cliManagerSessions: 'ok' } }
            const count = sessions[Math.min(reads++, 1)]
            if (count === null) throw new Error('not reached')
            return Array.from({ length: count }, () => ({}))
        },
        protocolAt: () => 3,
        localUuid: () => 'LOCAL',
        releaseExists: async () => true,
        sleep: async () => {},
        now: () => new Date('2026-12-19T01:02:03Z'),
        log: (line: string) => lines.push(line)
    })
    const calls = fs.readFileSync(log, 'utf-8').trim().split('\n').map((l) => JSON.parse(l) as { step: string; script: string })
    return { code, calls, steps: calls.map((c) => c.step), output: lines.join('\n') }
}

test('T2279 a verified update tidies last, and says in one line what went and what stayed', async () => {
    const tidy = [{ stdout: `${S}\nremoved=1.52.0-20261201T000000\nremoved=1.53.0-20261210T000000\nkept=${DIR} current\nkept=1.51.0-20261120T000000 open 4487\nend=1\n` }]
    const r = await run({ tidy })
    expect(r.code, r.output).toBe(0)
    expect(r.steps).toEqual(['probe', 'stage', 'restart', 'probe', 'tidy'])
    expect(r.calls[4].script).toContain(`DIR='${DIR}'`)
    const line = r.output.split('\n').filter((l) => l.includes('past update folders'))
    expect(line).toEqual([
        `Mac mini: past update folders — removed 2 (1.52.0-20261201T000000, 1.53.0-20261210T000000) · kept ${DIR} (the copy to go back to), 1.51.0-20261120T000000 (open in pid 4487)`
    ])
    expect(r.output).toContain('DONE — v1.54.0.')
})

test('T2279 nothing is tidied before the update is verified, nor by --check', async () => {
    expect((await run({}, { sessions: [3, 1] })).steps).toEqual(['probe', 'stage', 'restart', 'probe'])
    expect((await run({ restart: [{ stdout: `${S}\nerror=pid_changed\n` }] })).steps).toEqual(['probe', 'stage', 'restart'])
    expect((await run({ stage: [{ stdout: `${S}\nerror=download\n` }] })).steps).toEqual(['probe', 'stage'])
    expect((await run({ probe: [{ stdout: probeOut('1.54.0', 60001) }] })).steps).toEqual(['probe'])
    const check = await run({}, { argv: ['--check'] })
    expect(check.steps).toEqual(['probe'])
    expect(check.output).not.toContain('past update folders')
})

test('T2279 the update stays a success when lsof fails on the host', async () => {
    const r = await run({ tidy: [{ stdout: `${S}\nerror=lsof\nend=1\n` }] })
    expect(r.code, r.output).toBe(0)
    expect(r.output).toMatch(/3 → 3\s+updated/)
    expect(r.output).toContain('past update folders — nothing removed: lsof')
})

const GONE = 'removed=1.52.0-20261201T000000'
const WHOLE = `${S}\n${GONE}\nkept=${DIR} current\nend=1\n`
for (const [name, answer] of [
    ['ssh is lost', { status: 255 }],
    ['only the first line came', { stdout: `${S}\n`, status: 255 }],
    ['the connection drops half way', { stdout: `${S}\n${GONE}\n`, status: 255 }],
    ['every line came and ssh still failed', { stdout: WHOLE, status: 255 }],
    ['the last line says another thing', { stdout: WHOLE.replace('end=1', 'end=0') }],
    ['an error comes with removed folders', { stdout: WHOLE.replace('end=1', 'error=lsof\nend=1') }],
    ['an error is not one of ours', { stdout: `${S}\nerror=ls\nend=1\n` }],
    ['a removed name is cut', { stdout: WHOLE.replace(GONE, 'removed=1.5') }],
    ['a kept line is cut', { stdout: WHOLE.replace('end=1', 'kept=1.51.0-20261120T000000 op\nend=1') }],
    ['a folder is named twice', { stdout: WHOLE.replace(GONE, `${GONE}\n${GONE}`) }],
    ['a folder is both removed and kept', { stdout: WHOLE.replace('end=1', 'kept=1.52.0-20261201T000000 newer\nend=1') }],
    ['more comes after the last line', { stdout: `${WHOLE}removed=1.51.0-20261120T000000\n` }],
    ['the last line comes twice', { stdout: `${WHOLE}end=1\n` }],
    ['the copy to go back to is not named', { stdout: `${S}\n${GONE}\nend=1\n` }]
] as [string, Answer][]) {
    test(`T2279 an answer that is not whole claims nothing: ${name}`, async () => {
        const r = await run({ tidy: [answer] })
        expect(r.code, r.output).toBe(0)
        expect(r.output).toMatch(/3 → 3\s+updated/)
        expect(r.output).toContain('DONE — v1.54.0.')
        expect(r.output.split('\n').filter((l) => l.includes('past update folders'))).toEqual([
            'Mac mini: past update folders — the step was cut off, so what it removed is not known — look in ~/.climanager/app-updates there'
        ])
    })
}

test('T2279 with a session count that could not be read the update is not fully verified, so nothing is tidied', async () => {
    const r = await run({}, { sessions: [null, 3] })
    expect(r.code, r.output).toBe(0)
    expect(r.steps).toEqual(['probe', 'stage', 'restart', 'probe'])
    expect(r.output).toMatch(/\? → 3\s+updated/)
    expect(r.output).toContain('past update folders — not touched: the session count could not be read')
    expect((await run({}, { sessions: [null, null] })).steps).not.toContain('tidy')
})

// --- the tidy script itself, in a temporary home ------------------------------------------------

/** A real daemon has a system bundle's executable open too (csparser, seen 2027-01-02) — not the app it runs. */
const SYSTEM_BUNDLE = '/System/Library/Frameworks/Security.framework/Versions/A/PlugIns/csparser.bundle/Contents/MacOS/csparser'

const PAST = ['1.50.0-20261101T000000', '1.51.0-20261120T000000', '1.53.0-20261210T000000']

function world() {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2279-home-')))
    const root = path.join(home, '.climanager', 'app-updates')
    const exeOf = (name: string) => path.join(root, name, 'old', 'CLI Manager.app', 'Contents', 'MacOS', 'CLI Manager')
    for (const name of [...PAST, DIR]) {
        fs.mkdirSync(path.dirname(exeOf(name)), { recursive: true })
        fs.writeFileSync(exeOf(name), name)
    }
    /** When the replaced app was moved into `old`, as the folder itself tells. */
    const age = (name: string, minutes: number) => {
        const at = new Date(Date.now() - minutes * 60_000)
        fs.utimesSync(path.join(root, name, 'old'), at, at)
    }
    PAST.forEach((name) => age(name, 120))
    const bin = path.join(home, 'bin')
    fs.mkdirSync(bin)
    const tool = (name: string, body: string) => {
        fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
        return path.join(bin, name)
    }
    // the daemon this Mac really runs is not part of the test
    tool('ps', `/bin/ps "$@" | grep -E "${home}|/bin/sh -s$"; exit 0`)
    const left = () => fs.readdirSync(root).sort()
    const tidy = (lsof = '/usr/sbin/lsof', edit = (script: string) => script) => {
        const script = edit((hosts.tidyScript({ dir: DIR }) as string).replace('/usr/sbin/lsof', `'${lsof}'`))
        const result = spawnSync('/bin/sh', ['-s'], { input: script, encoding: 'utf-8', cwd: home, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` } })
        return { report: hosts.parseReport(result.stdout), stderr: result.stderr }
    }
    /** Answers like lsof: the caller's own descriptor on the folder first, then `rows`. */
    const fakeLsof = (rows: string[], { exit = 0, control = true, onLook = '' } = {}) => {
        fs.writeFileSync(path.join(home, 'rows'), rows.map((r) => `${r}\n`).join(''))
        const own = `p=$PPID; for i in 1 2 3 4; do printf 'p%s\\nf9\\ni1\\nn%s\\n' "$p" '${root}'; p=$(/bin/ps -o ppid= -p "$p" | tr -d ' '); done`
        return tool('lsof', `${control ? own : ''}\necho >> '${home}/looks'\n${onLook}\ncat '${home}/rows'\nexit ${exit}`)
    }
    /** A running daemon: its `ps` line says /Applications whatever it runs; returns what lsof says of it. */
    const daemon = (exe: string): string[] => {
        tool('ps', `echo " 4487 ${APP}/Contents/MacOS/CLI Manager ${APP}/Contents/Resources/app.asar/out/main/ptyDaemon.js"; /bin/ps "$@" | grep "/bin/sh -s$"; exit 0`)
        return ['p4487', 'ftxt', `i${fs.statSync(SYSTEM_BUNDLE).ino}`, `n${SYSTEM_BUNDLE}`, 'ftxt', `i${fs.statSync(exe).ino}`, `n${exe}`]
    }
    return { home, root, exeOf, age, left, tidy, tool, fakeLsof, daemon }
}

test('T2279 (real sh) the script parses and only past update folders nobody has open go', () => {
    const w = world()
    expect(spawnSync('/bin/sh', ['-n'], { input: hosts.tidyScript({ dir: DIR }), encoding: 'utf-8' }).stderr).toBe('')
    const outside = path.join(w.home, 'outside')
    fs.mkdirSync(path.join(outside, 'old'), { recursive: true })
    fs.writeFileSync(path.join(outside, 'old', 'mine'), 'x')
    fs.symlinkSync(outside, path.join(w.root, '1.40.0-20260901T000000'))
    for (const other of ['notes', '1.40-20260901T000000', '1.40.0-backup', '1.40.0-20260901T000000-copy', 'x1.40.0-20260901T000001']) fs.mkdirSync(path.join(w.root, other))
    fs.writeFileSync(path.join(w.root, '1.41.0-20260902T000000'), 'a file')
    fs.mkdirSync(path.join(w.root, '1.55.0-20261219T010204', 'new'), { recursive: true })
    fs.mkdirSync(path.join(w.root, '1.42.0-20260903T000000', 'keep-me'), { recursive: true })
    for (const n of ['1.42.0-20260903T000000', '1.43.0-20260904T000000']) fs.mkdirSync(path.join(w.root, n, 'old', 'CLI Manager.app'), { recursive: true })
    fs.mkdirSync(path.join(w.root, '1.43.0-20260904T000000', 'old', '.DS_Store', 'mine'), { recursive: true })
    fs.writeFileSync(path.join(w.root, PAST[0], 'old', '.DS_Store'), 'x')
    w.age(PAST[0], 120)
    fs.mkdirSync(path.join(w.root, PAST[0], 'new'))
    fs.mkdirSync(path.join(w.root, PAST[0], 'mnt'))
    // such a name must not be read as the start of the answer
    fs.mkdirSync(path.join(w.root, S))
    const before = w.left()

    const { report } = w.tidy(w.fakeLsof(w.daemon(w.exeOf(PAST[1]))))
    expect(report.error).toBeUndefined()
    expect(report.end).toBe('1')
    const gone = [PAST[0], PAST[2]]
    expect([...report.removed].sort()).toEqual(gone)
    expect(w.left()).toEqual(before.filter((n) => !gone.includes(n)))
    expect(report.kept).toEqual(expect.arrayContaining([`${DIR} current`, `${PAST[1]} open 4487`, '1.55.0-20261219T010204 newer', '1.42.0-20260903T000000 extra', '1.43.0-20260904T000000 extra', '1.40.0-20260901T000000 other', 'notes other']))
    expect(fs.readFileSync(path.join(outside, 'old', 'mine'), 'utf-8')).toBe('x')
})

test('T2279 (real sh) a daemon seen running somewhere else holds nothing back', () => {
    const w = world()
    const elsewhere = path.join(w.home, 'Applications', 'CLI Manager.app', 'Contents', 'MacOS', 'CLI Manager')
    fs.mkdirSync(path.dirname(elsewhere), { recursive: true })
    fs.writeFileSync(elsewhere, 'x')
    expect([...w.tidy(w.fakeLsof(w.daemon(elsewhere))).report.removed].sort()).toEqual(PAST)
    expect(w.left()).toEqual([DIR])
})

test('T2279 (real sh) an update another Mac may still be preparing stays', () => {
    const w = world()
    fs.mkdirSync(path.join(w.root, PAST[0], 'new', 'CLI Manager.app'), { recursive: true })
    fs.writeFileSync(path.join(w.root, PAST[1], 'app.dmg'), 'x')
    fs.mkdirSync(path.join(w.root, PAST[2], 'mnt', 'CLI Manager.app'), { recursive: true })
    const { report } = w.tidy(w.fakeLsof([]))
    expect(report.removed).toBeUndefined()
    expect(report.kept).toEqual([...PAST.map((n) => `${n} staged`), `${DIR} current`])
    expect(w.left()).toEqual([...PAST, DIR])
})

test('T2279 (real sh) only the folder of a finished update goes: without the app that was replaced it stays', () => {
    const w = world()
    const at = (name: string, ...rest: string[]) => path.join(w.root, name, ...rest)
    const unfinished = ['1.40.0-20260901T000000', '1.41.0-20260902T000000', '1.42.0-20260903T000000', '1.43.0-20260904T000000', '1.44.0-20260905T000000']
    fs.mkdirSync(at(unfinished[0]))
    fs.mkdirSync(at(unfinished[1], 'new'), { recursive: true })
    fs.mkdirSync(at(unfinished[2], 'old'), { recursive: true })
    fs.mkdirSync(at(unfinished[3], 'rejected-CLI Manager.app', 'Contents'), { recursive: true })
    fs.mkdirSync(at(unfinished[4], 'old'), { recursive: true })
    fs.symlinkSync(at(DIR, 'old', 'CLI Manager.app'), at(unfinished[4], 'old', 'CLI Manager.app'))
    const { report } = w.tidy(w.fakeLsof([]))
    expect(report.removed).toEqual(PAST)
    expect(report.kept).toEqual([...unfinished.map((n) => `${n} staged`), `${DIR} current`])
})

test('T2279 (real sh) a folder whose app was moved there within the hour stays: that update may still put it back', () => {
    const w = world()
    w.age(PAST[0], 55)
    w.age(PAST[1], 65)
    // what the restart step does: the move itself is what makes the folder new
    const app = path.join(w.root, PAST[2], 'old', 'CLI Manager.app')
    fs.renameSync(app, path.join(w.home, 'installed.app'))
    w.age(PAST[2], 120)
    expect(spawnSync('/bin/mv', [path.join(w.home, 'installed.app'), app]).status).toBe(0)
    const { report } = w.tidy(w.fakeLsof([]))
    expect(report.removed).toEqual([PAST[1]])
    expect(report.kept).toEqual([`${PAST[0]} recent`, `${PAST[2]} recent`, `${DIR} current`])
})

for (const [name, answer] of [['says nothing', 'exit 1'], ['gives the name and fails', '/usr/bin/find "$@"; exit 1']]) {
    test(`T2279 (real sh) when the move cannot be dated the folder stays: find ${name}`, () => {
        const w = world()
        w.tool('find', `case "$*" in *-mmin*) ${answer} ;; esac; exec /usr/bin/find "$@"`)
        const { report } = w.tidy(w.fakeLsof([]))
        expect(report.removed).toBeUndefined()
        expect(report.kept).toEqual([...PAST.map((n) => `${n} recent`), `${DIR} current`])
    })
}

test('T2279 (real sh) a daemon missing from a later look keeps every folder that look was for', () => {
    const w = world()
    const first = path.join(w.home, 'first')
    fs.writeFileSync(first, w.daemon(w.exeOf(PAST[1])).join('\n') + '\n')
    const { report } = w.tidy(w.fakeLsof([], { onLook: `[ "$(wc -l < '${w.home}/looks')" -ge 2 ] || cat '${first}'` }))
    expect(report.removed).toBeUndefined()
    expect(report.kept).toEqual([...PAST.map((n) => `${n} unsure`), `${DIR} current`])
})

test('T2279 (real sh) a word from awk is not believed when awk failed', () => {
    const w = world()
    w.tool('awk', `case "$*" in *'"free"'*) echo free; exit 1 ;; esac; exec /usr/bin/awk "$@"`)
    const { report } = w.tidy(w.fakeLsof(w.daemon(w.exeOf(PAST[1]))))
    expect(report.removed).toBeUndefined()
    expect(report.kept).toEqual([...PAST.map((n) => `${n} unsure`), `${DIR} current`])
})

test('T2279 (real sh) a link put in place of the folder just before it is entered is not followed', () => {
    for (const back of ['', "; rm '$R'; mv '$M' '$R'"]) {
        const w = world()
        const outside = path.join(w.home, 'other', 'app-updates')
        for (const name of [...PAST, DIR]) fs.mkdirSync(path.join(outside, name, 'old', 'CLI Manager.app'), { recursive: true })
        const moved = path.join(w.home, 'moved')
        const undo = back.replace(/\$R/g, w.root).replace(/\$M/g, moved)
        const { report } = w.tidy(w.fakeLsof([]), (script) => {
            const edited = script.replace('&& cd "$R"', `&& { mv '${w.root}' '${moved}'; ln -s '${outside}' '${w.root}'; cd "$R"${undo}; }`)
            expect(edited).not.toBe(script)
            return edited
        })
        expect(report.error).toBe('folder')
        expect(fs.readdirSync(outside).sort()).toEqual([...PAST, DIR])
    }
})

test('T2279 (real sh) a folder opened after the first look stays', () => {
    const w = world()
    const late = path.join(w.home, 'late')
    fs.writeFileSync(late, `p999\nfcwd\ni5\nn${path.join(w.root, PAST[2], 'old')}\n`)
    const { report } = w.tidy(w.fakeLsof([], { onLook: `[ "$(wc -l < '${w.home}/looks')" -lt 2 ] || cat '${late}'` }))
    expect(report.removed).toEqual(PAST.slice(0, 2))
    expect(report.kept).toContain(`${PAST[2]} open 999`)
})

test('T2279 (real sh) nothing outside is reached when the folder is swapped for a link half way', () => {
    const w = world()
    const outside = path.join(w.home, 'outside')
    for (const name of [...PAST, DIR]) fs.mkdirSync(path.join(outside, name, 'old', 'CLI Manager.app'), { recursive: true })
    w.tidy(w.fakeLsof([], { onLook: `[ -L '${w.root}' ] || { mv '${w.root}' '${w.home}/moved'; ln -s '${outside}' '${w.root}'; }` }))
    expect(fs.readdirSync(outside).sort()).toEqual([...PAST, DIR])
    expect(fs.readdirSync(path.join(w.home, 'moved'))).toContain(DIR)
})

for (const tool of ['awk', 'ps', 'find', 'ls', 'grep']) {
    test(`T2279 (real sh) ${tool} failing at any one call never removes a folder in use`, () => {
        for (let call = 1; call <= 6; call++) {
            const w = world()
            const lsof = w.fakeLsof(w.daemon(w.exeOf(PAST[1])))
            const real = fs.existsSync(path.join(w.home, 'bin', tool)) ? path.join(w.home, 'bin', `real-${tool}`) : spawnSync('/usr/bin/which', [tool], { encoding: 'utf-8', env: { PATH: '/usr/bin:/bin' } }).stdout.trim()
            if (real.startsWith(w.home)) fs.renameSync(path.join(w.home, 'bin', tool), real)
            w.tool(tool, `echo >> '${w.home}/calls'; [ "$(wc -l < '${w.home}/calls')" -ne ${call} ] || exit 2; exec '${real}' "$@"`)
            const { report } = w.tidy(lsof)
            expect(w.left(), `call ${call}: ${JSON.stringify(report)}`).toEqual(expect.arrayContaining([PAST[1], DIR]))
            expect(report.end).toBe('1')
        }
    })
}

type World = ReturnType<typeof world>
const untrusted: [string, string, (w: World) => string][] = [
    ['lsof fails', 'lsof', (w) => w.fakeLsof([], { exit: 1 })],
    ['lsof is missing', 'lsof', (w) => path.join(w.home, 'no-such-lsof')],
    ['lsof says nothing', 'lsof', (w) => w.fakeLsof([], { control: false })],
    ['lsof does not show the folder this step holds open', 'lsof', (w) => w.fakeLsof(['p1', 'fcwd', 'i2', 'n/'], { control: false })],
    ['the daemon is alive and lsof does not show what it runs', 'daemon', (w) => (w.daemon(w.exeOf(PAST[1])), w.fakeLsof([]))],
    ['the file the daemon runs is no longer at the path lsof gives', 'daemon', (w) => w.fakeLsof(w.daemon(w.exeOf(PAST[1])).map((l, i) => (i === 5 ? 'i1' : l)))],
    ['lsof does not show what the daemon runs and ps stops answering', 'daemon', (w) => {
        w.daemon(w.exeOf(PAST[1]))
        fs.renameSync(path.join(w.home, 'bin', 'ps'), path.join(w.home, 'bin', 'real-ps'))
        w.tool('ps', `echo >> '${w.home}/calls'; [ "$(wc -l < '${w.home}/calls')" -eq 1 ] || exit 1; exec '${w.home}/bin/real-ps' "$@"`)
        return w.fakeLsof([])
    }],
    ['lsof does not show what the daemon runs and ps fails after a few lines', 'daemon', (w) => {
        w.daemon(w.exeOf(PAST[1]))
        fs.renameSync(path.join(w.home, 'bin', 'ps'), path.join(w.home, 'bin', 'real-ps'))
        w.tool('ps', `echo >> '${w.home}/calls'; [ "$(wc -l < '${w.home}/calls')" -gt 1 ] || exec '${w.home}/bin/real-ps' "$@"; /bin/ps "$@" | grep '/bin/sh -s$'; exit 1`)
        return w.fakeLsof([])
    }],
    ['ps leaves out the step itself', 'ps', (w) => (w.tool('ps', 'exit 0'), w.fakeLsof([]))],
    ['the copy to go back to is a link to an older one', 'rollback', (w) => {
        const copy = path.join(w.root, DIR, 'old', 'CLI Manager.app')
        fs.rmSync(copy, { recursive: true })
        fs.symlinkSync(path.join(w.root, PAST[0], 'old', 'CLI Manager.app'), copy)
        return w.fakeLsof([])
    }],
    ['the folder of the copy to go back to is a link', 'rollback', (w) => {
        fs.rmSync(path.join(w.root, DIR, 'old'), { recursive: true })
        fs.symlinkSync(path.join(w.root, PAST[0], 'old'), path.join(w.root, DIR, 'old'))
        return w.fakeLsof([])
    }],
    ['ps fails', 'ps', (w) => (w.tool('ps', 'exit 1'), w.fakeLsof([]))],
    ['the copy to go back to is not there', 'rollback', (w) => (fs.rmSync(path.join(w.root, DIR, 'old'), { recursive: true }), w.fakeLsof([]))]
]
for (const [name, error, arrange] of untrusted) {
    test(`T2279 (real sh) nothing is removed when ${name}`, () => {
        const w = world()
        const lsof = arrange(w)
        const { report } = w.tidy(lsof)
        expect(report.error).toBe(error)
        expect(report.removed).toBeUndefined()
        expect(w.left()).toEqual([...PAST, DIR])
    })
}

test('T2279 (real sh) a linked app-updates folder is left alone, and a folder that cannot be removed is said', () => {
    const linked = world()
    fs.renameSync(linked.root, path.join(linked.home, 'elsewhere'))
    fs.symlinkSync(path.join(linked.home, 'elsewhere'), linked.root)
    expect(linked.tidy(linked.fakeLsof([])).report.error).toBe('folder')
    expect(linked.left()).toEqual([...PAST, DIR])

    const stuck = world()
    const locked = path.join(stuck.root, PAST[0], 'old')
    fs.chmodSync(locked, 0o500)
    try {
        const { report } = stuck.tidy(stuck.fakeLsof([]))
        expect(report.kept).toContain(`${PAST[0]} failed`)
        expect([...report.removed].sort()).toEqual(PAST.slice(1))
        expect(report.end).toBe('1')
    } finally {
        fs.chmodSync(locked, 0o700)
    }
})

test('T2279 the real lsof shows an open file, a working folder and a daemon whose app was moved there', async () => {
    test.skip(!fs.existsSync('/usr/sbin/lsof') || spawnSync('/usr/bin/cc', ['--version']).status !== 0, 'needs lsof and a C compiler')
    const w = world()
    const installed = path.join(w.home, 'Applications', 'CLI Manager.app')
    const exe = path.join(installed, 'Contents', 'MacOS', 'CLI Manager')
    fs.mkdirSync(path.dirname(exe), { recursive: true })
    const source = path.join(w.home, 'wait.c')
    fs.writeFileSync(source, '#include <unistd.h>\nint main(void) { write(1, "up", 2); sleep(60); return 0; }\n')
    expect(spawnSync('/usr/bin/cc', [source, '-o', exe], { encoding: 'utf-8' }).stderr).toBe('')
    const running: ChildProcess[] = []
    const folders = [...PAST, '1.52.0-20261205T000000']
    fs.mkdirSync(path.join(w.root, folders[3], 'old', 'CLI Manager.app'), { recursive: true })
    try {
        // started from the installed app, which an update then moves aside — the daemon's own story
        const daemon = spawn(exe, [path.join(installed, 'Contents/Resources/app.asar/out/main/ptyDaemon.js')], { stdio: ['ignore', 'pipe', 'ignore'] })
        running.push(daemon)
        await new Promise((resolve) => daemon.stdout!.once('data', resolve))
        fs.rmSync(path.join(w.root, PAST[0], 'old', 'CLI Manager.app'), { recursive: true })
        fs.renameSync(installed, path.join(w.root, PAST[0], 'old', 'CLI Manager.app'))
        for (const name of [PAST[0], folders[3]]) w.age(name, 120)
        const file = fs.openSync(w.exeOf(PAST[1]), 'r')
        running.push(spawn('/bin/sleep', ['60'], { stdio: [file, 'ignore', 'ignore'] }))
        fs.closeSync(file)
        running.push(spawn('/bin/sleep', ['60'], { stdio: 'ignore', cwd: path.join(w.root, PAST[2], 'old') }))
        await new Promise((resolve) => setTimeout(resolve, 300))

        const { report, stderr } = w.tidy()
        expect(daemon.exitCode ?? daemon.signalCode).toBeNull()
        expect(report.error, stderr).toBeUndefined()
        expect(report.removed).toEqual([folders[3]])
        expect(report.kept).toEqual(expect.arrayContaining(running.map((p, i) => `${PAST[i]} open ${p.pid}`)))
        expect(w.left()).toEqual([...PAST, DIR])

        // its file replaced under the same name: lsof still gives the old path, so it is not believed
        const moved = w.exeOf(PAST[0])
        fs.copyFileSync(moved, `${moved}.copy`)
        fs.rmSync(moved)
        fs.renameSync(`${moved}.copy`, moved)
        expect(w.tidy().report.error).toBe('daemon')
    } finally {
        running.forEach((p) => p.kill('SIGKILL'))
    }
    await expect.poll(() => spawnSync('/bin/ps', ['-p', String(running[0].pid)]).status).not.toBe(0)
    expect([...w.tidy().report.removed].sort()).toEqual(PAST)
    expect(w.left()).toEqual([DIR])
})

test('T2279 a home with Korean letters in its path is read the same way', () => {
    const w = world()
    const home = path.join(w.home, '집')
    fs.mkdirSync(home)
    fs.renameSync(path.join(w.home, '.climanager'), path.join(home, '.climanager'))
    const run = spawnSync('/bin/sh', ['-s'], { input: hosts.tidyScript({ dir: DIR }), encoding: 'utf-8', cwd: home, env: { HOME: home, PATH: `${w.home}/bin:/usr/bin:/bin` } })
    expect([...hosts.parseReport(run.stdout).removed].sort()).toEqual(PAST)
    expect(fs.readdirSync(path.join(home, '.climanager', 'app-updates'))).toEqual([DIR])
})
