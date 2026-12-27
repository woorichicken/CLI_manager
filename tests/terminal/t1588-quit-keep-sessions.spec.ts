import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { termText } from './helpers'
import { OLD_BUTTONS, QuitApp, alive, sleep } from './fixtures/quit-app'

/**
 * T1588 — ⌘Q › «Quit, Keep N Sessions Running» (decision 0023), an ordinary quit rather than T409's SIGKILL.
 * The native dialog is answered by a stand-in here.
 */

const KEEP = 'Quit, Keep'
const TERMINATE = 'Terminate All & Quit'

test.describe('T1588 quit, keep sessions', () => {
    let quit: QuitApp
    test.beforeEach(() => { quit = new QuitApp() })
    test.afterEach(() => quit.dispose())

    test('every session kept goes on in its own shell, twice in a row, and the number is the host\'s', async () => {
        test.setTimeout(150_000)
        const ids = ['s-1', 's-2', 's-3', 's-4', 's-5', 's-hidden']
        await quit.launch([
            { id: 'ws', name: 'ONE', path: quit.dir, sessions: ids.slice(0, 3).map((id) => quit.session(id)) },
            { id: 'ws2', name: 'TWO', path: quit.dir, sessions: [quit.session('s-4'), quit.session('s-5'), quit.session('s-hidden', { hidden: true })] }
        ], true)
        await quit.waitForStarts(ids)
        const shells = Object.fromEntries(ids.map((id) => [id, quit.starts(id)[0]]))

        const cancelled = await quit.ask('Cancel')
        const hosted = await quit.hosted()
        expect(hosted.map((row) => row.id)).toEqual(expect.arrayContaining(ids))
        expect(cancelled.buttons).toEqual(['Keep Running in Background', `Quit, Keep ${hosted.length} Sessions Running`, TERMINATE, 'Cancel'])
        expect(cancelled.buttons[cancelled.defaultId]).toBe('Keep Running in Background')
        expect(cancelled.buttons[cancelled.cancelId]).toBe('Cancel')
        expect(cancelled.detail).toContain('Until then, phone access, Autocron and the AI Control API stop')
        expect(quit.app.process().exitCode, 'Cancel keeps the app').toBeNull()

        for (const round of [1, 2]) {
            await quit.quit(KEEP)
            expect(quit.countSteps('will-quit'), 'quit once a round').toBe(round)
            await sleep(1_500)
            expect((await quit.hosted()).map((row) => row.id).sort(), `still running after quit ${round}`).toEqual(hosted.map((row) => row.id).sort())
            await quit.relaunch()
            for (const id of ids) await quit.waitForTerminal(id)
            for (const id of ids) expect(await quit.shellOf(id), `${id} is the same shell in run ${round + 1}`).toBe(shells[id])
            for (const id of ids) expect(quit.starts(id), `${id}: start command not typed again`).toEqual([shells[id]])
            expect(await termText(quit.page, 's-1')).not.toContain('Restored from previous session')
        }

        await quit.quit(TERMINATE)
        for (const id of ids) expect(alive(shells[id]), `${id} ended`).toBe(false)
        await expect.poll(() => alive(quit.daemonPid() ?? -1), { timeout: 10_000 }).toBe(false)
    })

    test('«Terminate All & Quit» ends every shell and the host before the app is gone', async () => {
        await quit.launch([quit.session('s-1'), quit.session('s-2')], true)
        await quit.waitForStarts(['s-1', 's-2'])
        const daemon = quit.daemonPid()!
        await quit.quit(TERMINATE)
        for (const id of ['s-1', 's-2']) expect(alive(quit.starts(id)[0]), `${id} ended`).toBe(false)
        await expect.poll(() => alive(daemon), { timeout: 10_000 }).toBe(false)
        expect(quit.daemonLog().match(/shutdown requested/g)).toHaveLength(1)
    })

    test('switch off: the dialog as it was, and a quit ends the shells', async () => {
        await quit.launch([quit.session('s-1')], false)
        await quit.waitForStarts(['s-1'])
        const asked = await quit.ask('Cancel')
        expect(asked.buttons).toEqual(OLD_BUTTONS)
        expect(asked.detail).toBe('What would you like to do?')
        expect([asked.defaultId, asked.cancelId]).toEqual([0, 2])
        expect((await quit.ask('Cancel')).buttons, 'asked again after Cancel').toEqual(OLD_BUTTONS)
        await quit.quit(TERMINATE)
        await expect.poll(() => alive(quit.starts('s-1')[0]), { timeout: 5_000 }).toBe(false)
        expect(fs.existsSync(path.join(quit.userData, 'pty-daemon', 'daemon.pid'))).toBe(false)
    })

    test('switched on with shells already in the app: only the host\'s are counted and kept', async () => {
        test.setTimeout(90_000)
        await quit.launch([quit.session('s-app')], false)
        await quit.waitForStarts(['s-app'])
        const discovery = JSON.parse(fs.readFileSync(path.join(quit.dir, 'manager', 'control-api.json'), 'utf8'))
        const api = async (method: string, route: string, body: unknown): Promise<{ session?: { id: string } }> => {
            const response = await fetch(discovery.url + route, {
                method,
                headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            })
            expect(response.ok, `${method} ${route} ${response.status}`).toBe(true)
            return response.json()
        }
        await api('PATCH', '/v1/settings', { keepSessionsAcrossRestarts: true })
        expect((await quit.ask('Cancel')).buttons, 'nothing in the host yet').toEqual(OLD_BUTTONS)

        const id = (await api('POST', '/v1/sessions', { path: quit.dir, name: 'late' })).session!.id
        await expect.poll(async () => (await quit.hosted()).map((row) => row.id), { timeout: 20_000 }).toEqual([id])
        const inHost = (await quit.hosted())[0].pid
        const mixed = await quit.ask('Cancel')
        expect(mixed.buttons[1]).toBe('Quit, Keep 1 Session Running')
        expect(mixed.detail).toMatch(/other sessions? runs? inside the app itself and ends? when it quits\./)
        await quit.quit(KEEP)
        await expect.poll(() => alive(quit.starts('s-app')[0]), { timeout: 5_000 }).toBe(false)
        expect(alive(inHost), 'the host\'s shell runs on').toBe(true)
    })

    test('a host that went down keeps nothing: the dialog as it was', async () => {
        await quit.launch([quit.session('s-1')], true)
        await quit.waitForStarts(['s-1'])
        process.kill(quit.daemonPid()!, 'SIGKILL')
        await expect.poll(() => termText(quit.page, 's-1'), { timeout: 15_000 }).toContain('Terminal host stopped')
        expect((await quit.ask('Cancel')).buttons).toEqual(OLD_BUTTONS)
    })

    test('a host that does not answer: asked within seconds, says so, and its sessions are there when it does', async () => {
        test.setTimeout(90_000)
        await quit.launch([quit.session('s-1'), quit.session('s-2')], true)
        await quit.waitForStarts(['s-1', 's-2'])
        const daemon = quit.daemonPid()!
        process.kill(daemon, 'SIGSTOP')
        const started = Date.now()
        const asked = await quit.ask('Cancel')
        expect(Date.now() - started, 'asked soon').toBeLessThan(4_000)
        expect(asked.buttons).toEqual(['Keep Running in Background', 'Quit, Keep Sessions Running', TERMINATE, 'Cancel'])
        expect(asked.detail).toContain('is not answering')
        expect(await quit.quit(KEEP), 'the app does not wait on it').toBeLessThan(10_000)
        process.kill(daemon, 'SIGCONT')
        await quit.relaunch()
        for (const id of ['s-1', 's-2']) {
            await quit.waitForTerminal(id)
            expect(await quit.shellOf(id)).toBe(quit.starts(id)[0])
            expect(quit.starts(id)).toHaveLength(1)
        }
    })
})
