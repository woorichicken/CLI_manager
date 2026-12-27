import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { APP_ROOT, termText, writeToTerminal } from './helpers'
import { Bench, daemonEntry, entryWith, shell, slowStart } from './fixtures/daemon-handoff'
import { git, newRepo } from './fixtures/git-shapes'
import { QuitApp, alive } from './fixtures/quit-app'

/** T997 — an app that quits, or whose folders do not answer, while the daemon the last version left changes to its code. */

const OLD = '0.0.1'
const KEEP = 'Quit, Keep'
const TERMINATE = 'Terminate All & Quit'

let bench: Bench
let quit: QuitApp
test.beforeEach(() => {
    bench = new Bench()
    quit = new QuitApp()
})
test.afterEach(async () => {
    await quit.dispose()
    bench.end()
})

/** The app under test, whose daemon code takes `ms` longer to come up. */
function slowApp(ms: number): string {
    const root = fs.realpathSync(bench.folder('slow'))
    execFileSync('/bin/cp', ['-Rc', path.join(APP_ROOT, 'out'), path.join(APP_ROOT, 'package.json'), root])
    for (const name of ['node_modules', 'resources']) fs.symlinkSync(path.join(APP_ROOT, name), path.join(root, name))
    const real = path.join(root, 'out/main/ptyDaemonReal.js')
    fs.renameSync(path.join(root, 'out/main/ptyDaemon.js'), real)
    entryWith(path.join(root, 'out/main'), 'ptyDaemon', slowStart(ms), real)
    return root
}

interface Left { daemon: number; shells: Record<string, number> }

/** The daemon of the last version, with shells that note what they hear. */
async function leftRunning(userData: string, ids: string[]): Promise<Left> {
    const { client, pid } = await bench.daemon(OLD, {}, daemonEntry, userData)
    const shells: Record<string, number> = {}
    for (const id of ids) {
        const pty = await client.spawn(shell(id, `stty -echo; while read x; do echo "heard $x by $$;"; echo "$x" >> '${heardFile(id)}'; done`))
        quit.track(shells[id] = pty.pid)
    }
    quit.track(pid)
    client.disconnect()
    return { daemon: pid, shells }
}

const heardFile = (id: string): string => path.join(quit.dir, `heard-${id}`)
const heard = (id: string): string[] => (fs.existsSync(heardFile(id)) ? fs.readFileSync(heardFile(id), 'utf8').trim().split('\n') : [])

async function launch(ids: string[], appRoot: string): Promise<Left> {
    let left: Left | null = null
    await quit.launch(ids.map((id) => quit.session(id, { initialCommand: undefined })), true, [], { showHomeWorkspace: false }, {
        appRoot,
        beforeLaunch: async (userData) => { left = await leftRunning(userData, ids) }
    })
    return left!
}

/** The daemon was told to change its code, and its new code is not up yet. */
const changing = (): Promise<void> => expect.poll(() => quit.daemonLog(), { timeout: 45_000, intervals: [10] }).toMatch(/handoff to \S+: \d+ terminals and/)
const tookOver = (): number => (quit.daemonLog().match(/took over as/g) ?? []).length

test('⌘Q while the daemon changes its code waits for it: one session is typed into, one is ended, and the first runs on', async () => {
    test.setTimeout(120_000)
    const left = await launch(['s-typed', 's-ended'], slowApp(3_500))
    for (const id of ['s-typed', 's-ended']) await quit.waitForTerminal(id)
    await changing()
    await quit.set({ answer: KEEP })
    await quit.app.evaluate(({ app, ipcMain }) => {
        ipcMain.emit('terminal-input', {}, 's-typed', 'words\r')
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        void handlers.get('terminal-kill')!({}, 's-ended')
        setTimeout(() => app.quit(), 0)
    })
    expect(tookOver(), 'asked while it changes').toBe(0)
    await quit.exited(30_000)
    expect(quit.asked(), 'nothing more to say').toHaveLength(1)
    await expect.poll(() => ({ heard: heard('s-typed'), runs: alive(left.shells['s-ended']) }), { timeout: 5_000 }).toEqual({ heard: ['words'], runs: false })
    expect((await quit.hosted()).map((row) => row.id)).toEqual(['s-typed'])
    expect(alive(left.shells['s-typed'])).toBe(true)
    expect(tookOver()).toBe(1)
})

for (const [ms, how] of [[2_000, ''], [6_500, ' that takes long']] as const) {
    test(`Terminate All & Quit during a change of code${how} ends every session`, async () => {
        test.setTimeout(120_000)
        const left = await launch(['s-one', 's-two'], slowApp(ms))
        for (const id of ['s-one', 's-two']) await quit.waitForTerminal(id)
        await changing()
        await quit.quit(TERMINATE)
        await expect.poll(() => [left.daemon, ...Object.values(left.shells)].filter(alive), { timeout: 8_000 }).toEqual([])
        expect(quit.asked()).toHaveLength(1)
        expect(quit.asked()[0].detail).toContain('is being updated, so what runs in it now is not known, and Terminate All & Quit may not end it.')
        expect(quit.asked()[0].detail).not.toContain('not answering')
    })
}

test('a change of code that outlasts a quit: the app stays and says so, and the next quit ends every session', async () => {
    test.setTimeout(120_000)
    const left = await launch(['s-one'], slowApp(19_000))
    await quit.waitForTerminal('s-one')
    await changing()
    await quit.set({ answer: TERMINATE })
    await quit.pressQuit()
    await expect.poll(() => quit.asked().length, { timeout: 25_000 }).toBe(2)
    expect(quit.asked()[1]).toMatchObject({ message: 'CLI Manager did not quit', buttons: ['OK'] })
    expect(quit.asked()[1].detail).toBe('The background process that runs your sessions is still being updated, so Terminate All & Quit may not end it.\nLook at it, then quit again.')
    await expect.poll(tookOver, { timeout: 20_000 }).toBe(1)
    await writeToTerminal(quit.page, 's-one', 'words\r')
    await expect.poll(() => heard('s-one'), { timeout: 5_000 }).toEqual(['words'])
    await quit.quit(TERMINATE)
    await expect.poll(() => [left.daemon, left.shells['s-one']].filter(alive), { timeout: 8_000 }).toEqual([])
})

test('a session ended during a change of code that the app stopped waiting for ends all the same', async () => {
    test.setTimeout(120_000)
    const left = await launch(['s-ended', 's-kept'], slowApp(36_000))
    for (const id of ['s-ended', 's-kept']) await quit.waitForTerminal(id)
    await changing()
    await quit.app.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        void handlers.get('terminal-kill')!({}, 's-ended')
    })
    await expect.poll(tookOver, { timeout: 45_000 }).toBe(1)
    await expect.poll(() => alive(left.shells['s-ended']), { timeout: 8_000 }).toBe(false)
    expect(alive(left.shells['s-kept'])).toBe(true)
})

test('⌘Q asks, and the daemon changes its code before it is answered: the session stays and takes what is typed', async () => {
    test.setTimeout(120_000)
    const left = await launch(['s-kept'], slowApp(1_000))
    await quit.waitForTerminal('s-kept')
    await quit.set({ hold: true, answer: KEEP })
    await quit.pressQuit()
    await expect.poll(() => quit.asked().length, { timeout: 10_000 }).toBe(1)
    expect(tookOver(), 'asked before').toBe(0)
    await expect.poll(tookOver, { timeout: 45_000 }).toBe(1)
    await writeToTerminal(quit.page, 's-kept', 'words\r')
    await quit.releaseDialog()
    await quit.exited(30_000)
    expect(quit.asked(), 'nothing more to say').toHaveLength(1)
    await expect.poll(() => heard('s-kept'), { timeout: 5_000 }).toEqual(['words'])
    expect((await quit.hosted()).map((row) => row.id)).toEqual(['s-kept'])
    expect(alive(left.shells['s-kept'])).toBe(true)
})

test('a project folder that never answers as the app starts: the daemon changes its code all the same, and typing goes on', async () => {
    test.setTimeout(120_000)
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    const root = fs.realpathSync(quit.dir)
    const stuck = newRepo(path.join(root, 'stuck'))
    const fine = newRepo(path.join(root, 'fine'))
    git(stuck, 'worktree', 'add', '-q', '-b', 'tree', path.join(root, 'tree'))
    const asks = path.join(quit.dir, 'asks')
    const bin = path.join(quit.dir, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
dir="$PWD"
if [ "$1" = "-C" ]; then dir="$2"; fi
if [ "$dir" = "${stuck}" ]; then echo $$ >> '${asks}'; exec "${process.execPath}" -e 'setInterval(() => { if (process.ppid === 1) process.exit() }, 250)'; fi
exec "${real}" "$@"
`, { mode: 0o755 })
    fs.writeFileSync(path.join(quit.dir, '.zshrc'), `export PATH='${bin}':$PATH\n`)
    quit.use({ HOME: quit.dir, ZDOTDIR: quit.dir, PATH: `${bin}:${process.env.PATH}`, CLIMANAGER_TEST_FOLDER_TIMEOUT_MS: '20000', CLIMANAGER_TEST_FOLDER_KILL_MS: '20500' })
    let left: Left | null = null
    await quit.launch([
        { id: 'stuck', name: 'Stuck', path: stuck, sessions: [quit.session('s-stuck', { initialCommand: undefined })] },
        { id: 'fine', name: 'Fine', path: fine, sessions: [quit.session('s-fine', { initialCommand: undefined })] }
    ], true, [], { showHomeWorkspace: false, showWorktrees: true }, {
        appRoot: slowApp(2_000),
        beforeLaunch: async (userData) => { left = await leftRunning(userData, ['s-stuck', 's-fine']) }
    })
    const typed: string[] = []
    for (const from = Date.now(); tookOver() === 0;) {
        expect(Date.now() - from, quit.daemonLog()).toBeLessThan(18_000)
        typed.push(`k${typed.length + 1}`)
        for (const id of ['s-stuck', 's-fine']) await writeToTerminal(quit.page, id, `${typed[typed.length - 1]}\r`)
    }
    const asked = fs.existsSync(asks) ? fs.readFileSync(asks, 'utf8').trim().split('\n').map(Number) : []
    expect(asked.filter(alive).length, 'its folder still has not answered').toBeGreaterThan(0)
    for (const id of ['s-stuck', 's-fine']) {
        await expect.poll(() => heard(id).length, { timeout: 10_000 }).toBeGreaterThan(0)
        await expect.poll(() => heard(id).at(-1), { timeout: 10_000 }).toBe(typed.at(-1))
        expect(heard(id), id).toEqual(typed.slice(typed.indexOf(heard(id)[0])))
        await expect.poll(() => termText(quit.page, id)).toContain(`heard ${typed.at(-1)} by ${left!.shells[id]};`)
        expect(await termText(quit.page, id), id).not.toMatch(/Terminal host|Not sent|Restored from previous session/)
    }
    await expect(quit.page.locator('[data-busy-overlay]')).toHaveCount(0)
})
