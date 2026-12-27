import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { fakeAgentShell } from './helpers'
import { QuitApp, alive, sleep } from './fixtures/quit-app'

/**
 * T1589 — what else can happen while the app quits (decision 0023), and how often each step then ran: ⌘Q again while it
 * asks or saves, a session asked for or just opened, an update being installed.
 */

const KEEP = 'Quit, Keep'
const TERMINATE = 'Terminate All & Quit'
const IDS = ['s-1', 's-2', 's-3']

test.describe('T1589 quit order', () => {
    let quit: QuitApp
    test.beforeEach(() => { quit = new QuitApp() })
    test.afterEach(() => quit.dispose())

    const shutdowns = (): number => quit.daemonLog().match(/shutdown requested/g)?.length ?? 0

    test('⌘Q again while the dialog is up asks once; after Cancel it asks again', async () => {
        await quit.launch([quit.session('s-1')], true)
        await quit.waitForStarts(['s-1'])
        await quit.set({ hold: true, answer: 'Cancel' })
        await quit.pressQuit(3)
        await expect.poll(() => quit.asked().length, { timeout: 5_000 }).toBe(1)
        await quit.pressQuit(2)
        await sleep(1_500)
        expect(quit.asked(), 'five presses, one dialog').toHaveLength(1)
        await quit.set({ hold: false })
        await quit.releaseDialog()
        await sleep(300)
        await quit.ask('Cancel')
        expect(quit.asked()).toHaveLength(2)
        expect(quit.countSteps('will-quit')).toBe(0)
    })

    for (const [answer, kept] of [[KEEP, true], [TERMINATE, false]] as const) {
        test(`«${answer}…» with ⌘Q three more times while histories are saved: saved, ${kept ? 'kept' : 'ended'} and quit once`, async () => {
            await quit.launch(IDS.map((id) => quit.session(id)), true)
            await quit.waitForStarts(IDS)
            await quit.set({ quitsInSave: 3 })
            const savedBefore = quit.countSteps('save ')
            await quit.quit(answer)
            expect(quit.countSteps('quit again')).toBe(3)
            // soft: one that goes too early misses several of these at once
            expect.soft(quit.asked()).toHaveLength(1)
            expect.soft(quit.countSteps('will-quit')).toBe(1)
            for (const id of IDS) expect.soft(quit.readSteps().slice(savedBefore).filter((step) => step === `save ${id}.ans`), `${id} saved`).toHaveLength(1)
            expect.soft(shutdowns(), 'shutdowns').toBe(kept ? 0 : 1)
            await sleep(500)
            for (const id of IDS) expect.soft(alive(quit.starts(id)[0]), `${id} runs on`).toBe(kept)
        })
    }

    test('Terminate with a session asked for while histories are saved: no shell is left for it', async () => {
        await quit.launch(IDS.map((id) => quit.session(id)), true)
        await quit.waitForStarts(IDS)
        await quit.set({ lateInSave: 's-late' })
        await quit.quit(TERMINATE)
        expect(quit.countSteps('late asked')).toBe(1)
        await expect.poll(() => alive(quit.daemonPid() ?? -1), { timeout: 10_000 }).toBe(false)
    })

    // How far the sessions' start is when ⌘Q comes; `asked` with a few waits, as the terminal host answers in its own time.
    for (const [at, waits] of [['asked', [0, 20, 60, 150]], ['ready', [0]], ['typed', [0]]] as const) {
        test(`kept while sessions start (${at}): a shell that is kept has its start command, any other gets it at the next start`, async () => {
            test.setTimeout(120_000)
            const fake = fakeAgentShell(quit.dir)
            fs.writeFileSync(path.join(fake.bin, 'claude'), `#!/bin/sh\necho $PPID >> '${quit.startsFile('s-claude')}'\n`, { mode: 0o755 })
            quit.use(fake.env)
            const ids = [...IDS, 's-claude']
            await quit.launch([...IDS.map((id) => quit.session(id)), quit.session('s-claude', { initialCommand: 'claude' })], true)
            await quit.waitForStarts(ids)
            const seen: string[] = []
            for (const wait of waits) {
                await quit.quit(TERMINATE)
                const before = Object.fromEntries(ids.map((id) => [id, quit.starts(id).length]))
                await quit.startAndQuit({ QUIT_AT_START: at, QUIT_AFTER_MS: String(wait) })
                await sleep(1_500)
                const kept = (await quit.hosted()).filter((row) => ids.includes(row.id))
                for (const { id, pid } of kept) expect(quit.starts(id).slice(before[id]), `${id} was kept with its command run in it (${at} ${wait})`).toEqual([pid])
                await quit.relaunch()
                for (const id of ids) await expect.poll(() => quit.starts(id).length, { timeout: 30_000, message: `${id} started (${at} ${wait})` }).toBe(before[id] + 1)
                for (const id of ids) expect(await quit.shellOf(id), `${id} shows that shell`).toBe(quit.starts(id).at(-1))
                for (const id of ids) expect(quit.starts(id), `${id}: once`).toHaveLength(before[id] + 1)
                seen.push(`${wait} ms: ${kept.length} kept`)
            }
            console.log(`[T1589] ${at} — ${seen.join(' · ')}`)
        })
    }

    test('an update that is installed while the dialog is up: sessions are kept whatever the dialog says then, and nothing asks', async () => {
        await quit.launch(IDS.map((id) => quit.session(id)), true, ['-r', path.join(__dirname, 'fixtures/capture-updater.cjs')])
        await quit.waitForStarts(IDS)
        await quit.app.evaluate(({ app, autoUpdater }, steps) => {
            const fsOfApp = process.getBuiltinModule('fs')
            const updater = (globalThis as unknown as { __updater: { quitAndInstall: () => void; autoInstallOnAppQuit: boolean } }).__updater
            updater.autoInstallOnAppQuit = false
            updater.quitAndInstall = () => {
                fsOfApp.appendFileSync(steps, 'install\n')
                autoUpdater.emit('before-quit-for-update')
                app.quit()
            }
        }, quit.steps)
        await quit.set({ hold: true, answer: TERMINATE })
        await quit.pressQuit()
        await expect.poll(() => quit.asked().length, { timeout: 5_000 }).toBe(1)
        await quit.page.evaluate(() => {
            const { api } = window as unknown as { api: { installUpdate: () => Promise<void> } }
            void api.installUpdate()
        })
        await quit.releaseDialog()
        await quit.exited()
        expect(quit.asked()).toHaveLength(1)
        expect(quit.countSteps('install')).toBe(1)
        expect(quit.countSteps('will-quit')).toBe(1)
        expect(shutdowns()).toBe(0)
        await sleep(500)
        for (const id of IDS) expect(alive(quit.starts(id)[0]), `${id} runs on through the update`).toBe(true)
        expect(fs.existsSync(path.join(quit.userData, 'scrollback', 's-1.ans'))).toBe(true)
    })
})
