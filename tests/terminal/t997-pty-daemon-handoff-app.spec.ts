import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { APP_ROOT, REPO_ROOT, closeApp, launchAppWithWorkspaces, termText, writeToTerminal, type LaunchResult } from './helpers'
import { Bench, breaks, numbers, shell, sleep, until } from './fixtures/daemon-handoff'

/**
 * T997 — an updated app starts on the daemon the last version left, with sessions in it (decision 0023, stage 2): the
 * daemon changes to the app's code while the terminals are open and typed into. The daemon says it is 0.0.1; the app is
 * the build under test.
 */

let bench: Bench
let result: LaunchResult | null = null
test.beforeEach(() => {
    bench = new Bench()
    result = null
})
test.afterEach(async () => {
    if (result) await closeApp(result)
    bench.end()
})

const OLD = '0.0.1'
const NOT_WANTED = /Restored from previous session|Terminal host|Not sent|Reconnecting|TYPED-AGAIN/

interface Left { pid: number; shellPid: number; stop: string }

/** Sessions the last version's app left running: a shell, output that does not stop, and an agent in the middle of a turn. */
async function leftRunning(userData: string, workMs: number, entry?: string): Promise<Left> {
    const { client, pid } = await bench.daemon(OLD, {}, entry, userData)
    const stop = path.join(bench.folder('stop'), 'now')
    const sh = await client.spawn(shell('s-shell', 'stty -echo; while read x; do echo "heard $x by $$;"; done'))
    await client.spawn(shell('s-count', `i=0; while [ ! -e '${stop}' ]; do i=$((i+1)); echo "n$i 한글"; sleep 0.01; done; echo "last $i"; exec cat`))
    const agent = await client.spawn({ ...shell('s-agent', ''), file: process.execPath, args: [path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs'), '--work-ms', String(workMs)] })
    await sleep(700)
    agent.write('a long job\r')
    await sleep(300)
    client.disconnect()
    return { pid, shellPid: sh.pid, stop }
}

async function start(workMs: number, appRoot?: string, afterLeft?: () => void): Promise<Left> {
    let left: Left | null = null
    result = await launchAppWithWorkspaces(
        [{ id: 'ws', name: 'T997WS', path: bench.folder('ws'), sessions: ['s-shell', 's-count', 's-agent'].map((id) => ({ id, name: id, initialCommand: 'echo TYPED-AGAIN' })) }],
        {
            settings: { keepSessionsAcrossRestarts: true },
            env: { CLIMANAGER_HOME: bench.folder('home') },
            ...(appRoot ? { appRoot } : {}),
            beforeLaunch: async (userData) => {
                left = await leftRunning(userData, workMs, appRoot && path.join(appRoot, 'out/main/ptyDaemon.js'))
                afterLeft?.()
            }
        }
    )
    return left!
}

const daemonVersion = (page: Page): Promise<string | null> =>
    page.evaluate(async () => (await (window as unknown as { api: { ptyDaemonRunning(): Promise<{ version: string | null } | null> } }).api.ptyDaemonRunning())?.version ?? null)

/** What the shell heard, in order. */
const heard = (text: string): number[] => [...text.matchAll(/heard k(\d+) by/g)].map((m) => Number(m[1]))

test('the terminals open in the app go on through the change, and every key typed meanwhile arrives once', async () => {
    const left = await start(9_000)
    const { page, app } = result!
    const version = await app.evaluate(({ app: a }) => a.getVersion())
    let typed = 0
    let changedAt = 0
    const from = Date.now()
    // One line every few milliseconds, all the way through.
    while (changedAt === 0 || Date.now() - changedAt < 1_000) {
        await writeToTerminal(page, 's-shell', `k${++typed}\r`)
        if (changedAt === 0 && (await daemonVersion(page)) === version) changedAt = Date.now()
        if (Date.now() - from > 30_000) throw new Error(`the daemon stayed on ${await daemonVersion(page)}`)
        await sleep(4)
    }
    await expect.poll(async () => heard(await termText(page, 's-shell')).at(-1), { timeout: 10_000 }).toBe(typed)
    const shellText = await termText(page, 's-shell')
    expect(breaks(heard(shellText))).toEqual([])
    expect(shellText).toContain(`by ${left.shellPid};`)

    await expect.poll(() => termText(page, 's-agent'), { timeout: 20_000 }).toContain('ANSWER[1]: a long job')
    fs.writeFileSync(left.stop, '')
    await expect.poll(() => termText(page, 's-count'), { timeout: 10_000 }).toMatch(/last \d+/)
    const counted = await termText(page, 's-count')
    expect(breaks(numbers(counted))).toEqual([])
    expect(numbers(counted).at(-1)).toBe(Number(/last (\d+)/.exec(counted)![1]))

    for (const id of ['s-shell', 's-count', 's-agent']) expect(await termText(page, id), id).not.toMatch(NOT_WANTED)
    expect((await termText(page, 's-agent')).match(/ANSWER\[/g)).toHaveLength(1)
    expect(Number(fs.readFileSync(path.join(result!.userDataDir, 'pty-daemon/daemon.pid'), 'utf8').split('\n')[0])).toBe(left.pid)
    expect(result!.pageErrors).toEqual([])
    const log = fs.readFileSync(path.join(result!.userDataDir, 'pty-daemon/daemon.log'), 'utf8')
    console.log(`app: ${typed} lines typed · rehearsal ${/passed in (\d+)ms/.exec(log)?.[1]} ms · stopped ${/stopped for (\d+)ms\n/.exec(log.slice(log.indexOf('took over')))?.[1]} ms`)
})

test('new code that cannot start is left alone: the app works on the daemon as it was', async () => {
    // A copy of the app, as installed: the update replaces its files while the daemon started from them runs on.
    const broken = fs.realpathSync(bench.folder('broken'))
    execFileSync('/bin/cp', ['-Rc', path.join(APP_ROOT, 'out'), path.join(APP_ROOT, 'package.json'), broken])
    fs.symlinkSync(path.join(APP_ROOT, 'node_modules'), path.join(broken, 'node_modules'))
    fs.symlinkSync(path.join(APP_ROOT, 'resources'), path.join(broken, 'resources'))
    const left = await start(1_000, broken, () => {
        fs.writeFileSync(path.join(broken, 'out/main/ptyDaemon.js'), `throw new Error('broken on purpose')\n`)
    })
    const { page } = result!
    const log = path.join(result!.userDataDir, 'pty-daemon/daemon.log')
    await until(() => /rehearsal the new code failed/.test(fs.readFileSync(log, 'utf8')), 20_000)
    await writeToTerminal(page, 's-shell', 'k1\r')
    await expect.poll(async () => heard(await termText(page, 's-shell'))).toEqual([1])
    expect(await termText(page, 's-shell')).toContain(`by ${left.shellPid};`)
    expect(await daemonVersion(page)).toBe(OLD)
    for (const id of ['s-shell', 's-count', 's-agent']) expect(await termText(page, id), id).not.toMatch(NOT_WANTED)
})
