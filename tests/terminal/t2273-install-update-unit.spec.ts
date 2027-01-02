import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const source = fs.readFileSync(path.join(__dirname, '../../src/main/index.ts'), 'utf8')
function section(start: string, end: string): string {
    const from = source.indexOf(start)
    const to = source.indexOf(end, from)
    if (from < 0 || to < 0) throw Error(start)
    return source.slice(from, to)
}
const code = ts.transpile([
    section('const GO_IN_BEFORE_QUIT_MS', 'async function endAllAndQuit'),
    section('let quitPhase:', '\n'),
    section("app.on('before-quit'", 'async function askThenQuit'),
    section("app.on('window-all-closed'", '\n})') + '\n})',
    section('const INSTALL_PAINT_DELAY_MS', '\n'),
    section('let installAsked =', '\n})') + '\n})'
].join('\n'), { target: ts.ScriptTarget.ES2022 })

function updater(keepsDaemonPtys = true, onSave?: () => void) {
    let now = 0
    const steps: string[] = []
    const timers: Array<{ at: number; run: () => void }> = []
    const pending = new Set<string>()
    const watch = { since: now, host: 1 }
    let install!: () => void
    const app: Record<string, (event: { preventDefault(): void }) => void> = {}
    const terminalManager = {
        keepsDaemonPtys, startsNoMore: false, hostLink: () => watch,
        typedNotIn: () => [], startsNotIn: () => [], lostHostSince: () => false, hostsBehind: () => [],
        killAll: ({ keepDaemonPtys }: { keepDaemonPtys: boolean }) => steps.push(keepDaemonPtys ? 'keep' : 'end')
    }
    const scope = {
        terminalManager, awaitingStartCommand: new Set(), phoneLinesUnderway: () => [], sessionNameOf: String,
        conversationService: { sendsUnderway: () => [], messagesHeld: () => 1 },
        controlApiService: { inputUnderway: () => [...pending] },
        app: { on: (name: string, handler: (typeof app)[string]) => { app[name] = handler }, quit: () => steps.push('quit') },
        isBackgroundMode: false, process: { platform: 'darwin' },
        ipcMain: { on: () => {}, handle: (_: string, handler: typeof install) => { install = handler } },
        autoUpdater: { quitAndInstall: () => steps.push('install') },
        sendUpdateStatus: (status: string) => steps.push(status),
        saveHistoryBeforeQuit: async () => { steps.push('save'); onSave?.() },
        performance: { now: () => now },
        setTimeout: (run: () => void, ms: number) => timers.push({ at: now + ms, run })
    }
    new Function(...Object.keys(scope), code)(...Object.values(scope))
    async function advance(to: number) {
        while (timers.length && timers[0].at <= to) {
            const timer = timers.shift()!
            now = timer.at
            timer.run()
            await new Promise<void>((resolve) => setImmediate(resolve))
        }
        now = to
    }
    return { install, app, steps, pending, advance, terminalManager, scope }
}

test('install waits for input including a later request and disconnects in the same turn as the last check', async () => {
    const { install, steps, pending, advance, terminalManager, scope } = updater()
    pending.add('first')
    install()
    await advance(200)
    expect(steps).toEqual(['installing', 'save'])
    pending.add('second')
    pending.delete('first')
    await advance(500)
    expect(terminalManager.startsNoMore).toBe(false)
    expect(steps).toHaveLength(2)
    pending.clear()
    scope.controlApiService.inputUnderway = () => {
        queueMicrotask(() => { if (!steps.includes('keep')) steps.push('gap') })
        return []
    }
    await advance(550)
    expect(steps).toEqual(['installing', 'save', 'keep', 'install'])
})

test('no input adds no delay beyond painting the update status and saving', async () => {
    const { install, advance, steps } = updater()
    install()
    await advance(149)
    expect(steps).toEqual(['installing'])
    await advance(150)
    expect(steps).toEqual(['installing', 'save', 'keep', 'install'])
})

test('install goes ahead after fifteen seconds even if input never stops', async () => {
    const { install, advance, steps, pending } = updater()
    pending.add('busy')
    install()
    await advance(14999)
    expect(steps).toEqual(['installing', 'save'])
    await advance(15020)
    expect(steps).toEqual(['installing', 'save', 'keep', 'install'])
})

test('a failed input check still lets the update install', async () => {
    const { install, advance, steps, scope } = updater()
    scope.controlApiService.inputUnderway = () => { steps.push('check'); throw Error('no host') }
    install()
    await advance(200)
    expect(steps).toEqual(['installing', 'save', 'check', 'keep', 'install'])
})

test('the installer closing the windows is not taken for a quit: the app stays until it has installed', async () => {
    const { install, advance, steps, app, scope } = updater()
    scope.autoUpdater.quitAndInstall = () => { app['window-all-closed']({ preventDefault: () => {} }); return steps.push('install') }
    install()
    await advance(200)
    expect(steps).toEqual(['installing', 'save', 'keep', 'install'])
})

test('pressed twice while it waits it installs once; pressed again after an install that did not go through it tries again', async () => {
    const { install, advance, steps, pending } = updater()
    pending.add('busy')
    install()
    await advance(300)
    install()
    pending.clear()
    await advance(20000)
    expect(steps).toEqual(['installing', 'save', 'keep', 'install'])
    install()
    await advance(20200)
    expect(steps.slice(4)).toEqual(['installing', 'save', 'keep', 'install'])
})

test('pressed again after letting go of the terminals failed it tries again', async () => {
    const { install, advance, steps, scope } = updater()
    const { killAll } = scope.terminalManager
    scope.terminalManager.killAll = () => { throw Error('no host') }
    const runner = process.listeners('unhandledRejection')
    process.removeAllListeners('unhandledRejection')
    process.on('unhandledRejection', () => {})
    install()
    await advance(300)
    process.removeAllListeners('unhandledRejection')
    runner.forEach((listener) => process.on('unhandledRejection', listener))
    scope.terminalManager.killAll = killAll
    install()
    await advance(600)
    expect(steps).toEqual(['installing', 'save', 'installing', 'save', 'keep', 'install'])
})

test('a Mac shutdown goes through while an update waits', async () => {
    const { install, advance, steps, pending, app } = updater()
    pending.add('busy')
    install()
    await advance(200)
    expect(steps).toEqual(['installing', 'save'])
    app['before-quit']({ preventDefault: () => steps.push('blocked') })
    pending.clear()
    await advance(1000)
    expect(steps).toEqual(['installing', 'save', 'keep', 'install'])
})

test('with the switch off even a busy terminal ends without waiting', async () => {
    const { install, advance, steps, pending, terminalManager } = updater(false)
    pending.add('busy')
    install()
    await advance(150)
    expect(steps).toEqual(['installing', 'save', 'end', 'install'])
    expect(terminalManager.startsNoMore).toBe(false)
})

test('turning session retention off during the wait ends the terminals without waiting for more input', async () => {
    const { install, advance, steps, pending, terminalManager } = updater()
    pending.add('busy')
    install()
    await advance(200)
    expect(steps).toEqual(['installing', 'save'])
    terminalManager.keepsDaemonPtys = false
    await advance(220)
    expect(steps).toEqual(['installing', 'save', 'end', 'install'])
})

test('turning session retention on during the history save keeps the daemon terminals', async () => {
    const { install, advance, steps, terminalManager } = updater(false, () => { terminalManager.keepsDaemonPtys = true })
    install()
    await advance(150)
    expect(steps).toEqual(['installing', 'save', 'keep', 'install'])
})
