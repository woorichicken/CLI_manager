import { test, expect, type Locator } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { WebSocket } from 'ws'
import { REPO_ROOT, fakeAgentShell, waitForBufferText } from './helpers'
import { OLD_BUTTONS, QuitApp, alive, sleep } from './fixtures/quit-app'

/**
 * T1589 — what a quit that keeps sessions must not lose, or leave behind (decision 0023): words and messages still on
 * their way, a message that begins to wait in Chat, an End pressed meanwhile, a Mac that logs out.
 */

const KEEP = 'Quit, Keep'
const TERMINATE = 'Terminate All & Quit'

interface InApp {
    __quit: { release: () => void }
    __typing?: NodeJS.Timeout
}

test.describe('T1589 nothing lost by a quit', () => {
    let quit: QuitApp
    test.beforeEach(() => { quit = new QuitApp() })
    test.afterEach(() => quit.dispose())

    /** Each look at what reads an Enter answers after 700 ms, within the time it has. */
    const slowLooks = (): Promise<void> => quit.app.evaluate((_, steps) => {
        const { promisify } = process.getBuiltinModule('util')
        type Run = (file: string, args: string[], ...rest: unknown[]) => Promise<{ stdout: string }>
        const execFile = process.getBuiltinModule('child_process').execFile as unknown as Record<symbol, Run>
        const run = execFile[promisify.custom]
        // both looks answer late, and within the second each has
        execFile[promisify.custom] = async function (command, args, ...rest) {
            const looks = (command === '/bin/sh' && args?.[1]?.includes('__CLIM_READS__')) || (command === '/bin/ps' && args?.[1] === 'tpgid=')
            if (!looks) return run.call(this, command, args, ...rest)
            process.getBuiltinModule('fs').appendFileSync(steps, 'slow look\n')
            await new Promise((resolve) => setTimeout(resolve, 700))
            return { stdout: command === '/bin/ps' ? '1' : '' }
        }
    }, quit.steps)

    test('an Enter that still waits to hear what reads it goes in before the host is let go of, with the line typed behind it', async () => {
        const fake = fakeAgentShell(quit.dir)
        const order = path.join(quit.dir, 'order')
        fs.writeFileSync(path.join(fake.bin, 'claude'), `#!/bin/sh\necho claude >> '${order}'\n`, { mode: 0o755 })
        quit.use(fake.env)
        await quit.launch([quit.session('s-1')], true)
        await quit.waitForStarts(['s-1'])
        await quit.set({ hold: true, answer: KEEP })
        await quit.pressQuit()
        await expect.poll(() => quit.asked().length).toBe(1)
        await slowLooks()
        await quit.app.evaluate(({ ipcMain }, file) => {
            ipcMain.emit('terminal-input', {}, 's-1', '\x03')
            for (const key of 'claude') ipcMain.emit('terminal-input', {}, 's-1', key)
            ipcMain.emit('terminal-input', {}, 's-1', '\r')
            ipcMain.emit('terminal-input', {}, 's-1', `echo followed >> '${file}'\r`)
            ;(globalThis as unknown as InApp).__quit.release()
        }, order)
        await quit.exited()
        expect(quit.countSteps('slow look')).toBeGreaterThan(1)
        await expect.poll(() => fs.existsSync(order) ? fs.readFileSync(order, 'utf8') : '', { timeout: 5_000 }).toBe('claude\nfollowed\n')
        expect(alive(quit.starts('s-1')[0])).toBe(true)
    })

    const agent = (more = ''): string => `node '${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')}' --box --work-ms 1 ${more}`
    const screen = async (id: string): Promise<string> => (await quit.api(`/v1/sessions/${id}/output?lines=60`)).text

    test('a message on its way when the quit is chosen goes in, and so do another one and a new session\'s first prompt sent meanwhile', async () => {
        test.setTimeout(90_000)
        await quit.launch([quit.session('s-agent', { initialCommand: agent('--drop-enters 2'), cliToolName: 'claude' })], true)
        await expect.poll(() => screen('s-agent'), { timeout: 20_000 }).toContain('❯')
        await quit.set({ hold: true, answer: KEEP })
        await quit.pressQuit()
        await expect.poll(() => quit.asked().length).toBe(1)
        const first = quit.api('/v1/sessions/s-agent/input', { text: 'the first message' })
        await expect.poll(() => screen('s-agent')).toContain('the first message')
        await quit.releaseDialog()
        const second = quit.api('/v1/sessions/s-agent/input', { text: 'the second message' })
        const opened = quit.api('/v1/sessions', { workspaceId: 'ws', name: 'opened late', command: agent(), prompt: 'the first prompt' })
        expect([(await first).status, (await second).status]).toEqual([200, 200])
        const { session } = JSON.parse((await opened).text) as { session: { id: string } }
        await quit.exited()
        expect(quit.asked(), 'nothing to say').toHaveLength(1)
        await quit.relaunch()
        await expect.poll(() => screen('s-agent').catch(() => ''), { timeout: 20_000 }).toContain('ANSWER[2]: the second message')
        expect(await screen('s-agent')).toContain('ANSWER[1]: the first message')
        await expect.poll(() => screen(session.id), { timeout: 20_000 }).toContain('ANSWER[1]: the first prompt')
    })

    const UPDATER = ['-r', path.join(__dirname, 'fixtures/capture-updater.cjs')]
    /** An update that is ready, whose installer only notes `install`. */
    const offerUpdate = async (): Promise<Locator> => {
        await quit.app.evaluate(({ BrowserWindow }, steps) => {
            const updater = (globalThis as unknown as { __updater: { quitAndInstall: () => void } }).__updater
            updater.quitAndInstall = () => process.getBuiltinModule('fs').appendFileSync(steps, 'install\n')
            for (const win of BrowserWindow.getAllWindows()) win.webContents.send('update-status', { status: 'ready', version: '9.9.9' })
        }, quit.steps)
        return quit.page.locator('[data-update-notification="ready"]')
    }

    test('words that never come to an end keep the app after fifteen seconds; it says so, and that an update asked for meanwhile was not installed', async () => {
        test.setTimeout(90_000)
        quit.use(fakeAgentShell(quit.dir).env)
        await quit.launch([quit.session('s-1')], true, UPDATER)
        await quit.waitForStarts(['s-1'])
        const update = await offerUpdate()
        await slowLooks()
        await quit.app.evaluate(({ ipcMain }) => {
            const type = (): void => { for (const key of 'claude\r') ipcMain.emit('terminal-input', {}, 's-1', key) }
            type()
            ;(globalThis as unknown as InApp).__typing = setInterval(type, 700)
        })
        await quit.set({ answer: KEEP, hold: true })
        const chosen = Date.now()
        await quit.pressQuit()
        await expect.poll(() => quit.asked().length).toBe(1)
        await quit.releaseDialog()
        await sleep(2_000)
        await update.getByRole('button', { name: 'Install' }).click()
        await expect.poll(() => quit.asked().length, { timeout: 25_000 }).toBe(2)
        expect(Date.now() - chosen).toBeGreaterThan(14_000)
        expect(quit.asked()[1].detail).toContain('The update was not installed. Press Install again.')
        await expect(quit.page.getByText('Installing update')).toHaveCount(0)
        expect(quit.countSteps('install')).toBe(0)
        expect(quit.asked()[1].message).toBe('CLI Manager did not quit')
        expect(quit.asked()[1].detail).toContain('«s-1»: what was typed has not all gone in.')
        await quit.app.evaluate(() => clearInterval((globalThis as unknown as InApp).__typing))
        await quit.releaseDialog()
        await sleep(1_000)
        expect(quit.countSteps('install'), 'not by itself').toBe(0)
        await update.getByRole('button', { name: 'Install' }).click()
        await expect.poll(() => quit.countSteps('install')).toBe(1)
        await quit.pressQuit()
        await quit.exited()
        expect(alive(quit.starts('s-1')[0])).toBe(true)
    })

    const LATE = ['-r', path.join(__dirname, 'fixtures/late-start-commands.cjs')]

    test('a start command on its way is typed before the host is let go of, whatever was typed before it', async () => {
        quit.use({ QUIT_LATE_COMMANDS_MS: '3000' })
        await quit.launch([quit.session('s-1')], true, LATE)
        await expect.poll(async () => (await quit.hosted()).map((row) => row.id), { timeout: 15_000 }).toContain('s-1')
        await quit.app.evaluate(({ ipcMain }) => { ipcMain.emit('terminal-input', {}, 's-1', '\x03') })
        expect(quit.starts('s-1')).toEqual([])
        await quit.quit(KEEP)
        expect(quit.asked()).toHaveLength(1)
        await expect.poll(() => quit.starts('s-1').length, { timeout: 5_000 }).toBe(1)
        quit.track(quit.starts('s-1')[0])
    })

    for (const [gone, before] of [['loaded anew', false], ['closed while the shell was still being made', true]] as const) {
        test(`the window that would have typed a start command was ${gone}: the quit does not wait for it`, async () => {
            quit.use({ QUIT_LATE_COMMANDS_MS: '60000' })
            await quit.launch([quit.session('s-1')], true, LATE)
            const hosted = async (): Promise<string[]> => (await quit.hosted()).map((row) => row.id)
            await expect.poll(hosted, { timeout: 15_000 }).toContain('s-1')
            if (before) {
                const daemon = quit.daemonPid()!
                process.kill(daemon, 'SIGSTOP')
                void quit.api('/v1/sessions', { workspaceId: 'ws', name: 'late', command: 'true' }).catch(() => undefined)
                await sleep(1_500)
                await quit.app.evaluate(({ BrowserWindow }) => { for (const win of BrowserWindow.getAllWindows()) win.destroy() })
                process.kill(daemon, 'SIGCONT')
            } else {
                await quit.page.reload()
                await quit.waitForTerminal('s-1')
            }
            await sleep(1_000)
            const kept = await hosted()
            expect(kept.length).toBeGreaterThan(before ? 2 : 1)
            expect(await quit.quit(KEEP)).toBeLessThan(10_000)
            expect(quit.asked()).toHaveLength(1)
            expect((await hosted()).sort()).toEqual(kept.sort())
        })
    }

    test('a remote session whose launcher could not be made does not hold the quit back', async () => {
        fs.mkdirSync(path.join(quit.dir, 'manager'))
        fs.writeFileSync(path.join(quit.dir, 'manager', 'remote'), 'a file where the folder goes')
        await quit.launch([quit.session('s-1'), { id: 's-ssh', name: 's-ssh', remote: { host: 'nowhere' } }], true)
        await quit.waitForStarts(['s-1'])
        await expect.poll(async () => (await quit.hosted()).map((row) => row.id), { timeout: 15_000 }).toContain('s-ssh')
        await sleep(1_500)
        expect(await quit.quit(KEEP)).toBeLessThan(10_000)
        expect(quit.asked()).toHaveLength(1)
    })

    /** `cat` in s-1 writes what is pasted to a file; the host is stopped before the paste, unless it `answers`. */
    const pasteThenQuit = async (size: number, answers: boolean): Promise<{ daemon: number; arrived: () => number; lines: number }> => {
        const got = path.join(quit.dir, 'got')
        await quit.launch([quit.session('s-1')], true, UPDATER)
        await quit.waitForStarts(['s-1'])
        const type = (text: string): Promise<void> => quit.app.evaluate(({ ipcMain }, words) => { ipcMain.emit('terminal-input', {}, 's-1', words) }, text)
        await type(`stty -echo; cat > '${got}'\r`)
        await expect.poll(() => fs.existsSync(got), { timeout: 10_000 }).toBe(true)
        const daemon = quit.daemonPid()!
        if (!answers) process.kill(daemon, 'SIGSTOP')
        const lines = size / 50
        await type(Array.from({ length: lines }, (_, i) => `${i}`.padEnd(49, 'x') + '\n').join(''))
        await quit.set({ answer: KEEP })
        await quit.pressQuit()
        return { daemon, lines, arrived: () => fs.readFileSync(got, 'utf8').split('\n').filter((line) => line.length === 49).length }
    }

    test('9,000 characters pasted while the host does not answer: the app does not quit without them, and says so; nothing of an update put off again', async () => {
        test.setTimeout(90_000)
        const { daemon, arrived, lines } = await pasteThenQuit(9_000, false)
        const update = await offerUpdate()
        await sleep(2_000)
        await update.getByRole('button', { name: 'Install' }).click()
        await update.getByRole('button', { name: 'Later' }).click()
        await expect.poll(() => quit.asked().length, { timeout: 25_000 }).toBe(2)
        expect(quit.asked()[1].message).toBe('CLI Manager did not quit')
        expect(quit.asked()[1].detail).toBe('The background process that runs your sessions has not taken in all that was typed.\nLook at it, then quit again.')
        process.kill(daemon, 'SIGCONT')
        await quit.quit(KEEP)
        await expect.poll(arrived).toBe(lines)
        expect(alive(quit.starts('s-1')[0])).toBe(true)
    })

    test('100,000 characters, and the host answers again within the time: they go in, then the app quits', async () => {
        const { daemon, arrived, lines } = await pasteThenQuit(100_000, false)
        await sleep(4_000)
        expect(quit.countSteps('will-quit'), 'it waits').toBe(0)
        process.kill(daemon, 'SIGCONT')
        await quit.exited()
        expect(quit.asked()).toHaveLength(1)
        await expect.poll(arrived, { timeout: 10_000 }).toBe(lines)
    })

    test('100,000 characters into a host that answers: the app quits at once, and they go in', async () => {
        const pasted = Date.now()
        const { arrived, lines } = await pasteThenQuit(100_000, true)
        const asked = Date.now()
        await quit.exited()
        expect(Date.now() - asked, `pressed ${asked - pasted} ms after the start`).toBeLessThan(5_000)
        expect(quit.asked()).toHaveLength(1)
        await expect.poll(arrived, { timeout: 10_000 }).toBe(lines)
    })

    test('a line sent from a phone goes in whole: its Enter, and the key typed behind it, come after the text', async () => {
        const order = path.join(quit.dir, 'order')
        const owner = 'owner@example.com'
        const status = path.join(quit.dir, 'tailscale.json')
        fs.writeFileSync(status, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.example.ts.net.' }, User: { 42: { LoginName: owner } } }))
        quit.use({ CLIMANAGER_PHONE_TAILSCALE_STATUS: status })
        await quit.launch([quit.session('s-1')], true, [], { phone: { enabled: true, port: 0 } })
        await quit.waitForStarts(['s-1'])
        const phonePort = (): Promise<number | null> => quit.page.evaluate(async () => (await window.api.getPhoneState()).port)
        await expect.poll(phonePort, { timeout: 15_000 }).not.toBeNull()
        const port = await phonePort()
        // the time between the text and its Enter, long enough to quit in
        await quit.app.evaluate(() => {
            const real = globalThis.setTimeout
            globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => real(run, ms === 60 ? 2_500 : ms, ...rest as [])) as typeof setTimeout
        })
        const phone = new WebSocket(`ws://127.0.0.1:${port}/api/phone/terminal?session=s-1`, {
            headers: { 'Tailscale-User-Login': owner, 'X-Forwarded-For': '100.101.102.103' }
        })
        const heard: Array<{ type: string }> = []
        phone.on('message', (raw) => heard.push(JSON.parse(String(raw))))
        phone.on('error', () => undefined)
        await expect.poll(() => heard.some((message) => message.type === 'snapshot'), { timeout: 10_000 }).toBe(true)
        phone.send(JSON.stringify({ type: 'line', lineId: 1, data: `echo line >> '${order}'` }))
        phone.send(JSON.stringify({ type: 'input', data: `echo behind >> '${order}'\r` }))
        await expect.poll(() => quit.api('/v1/sessions/s-1/output?lines=20').then((answer) => answer.text)).toContain('echo line')
        await quit.quit(KEEP)
        phone.terminate()
        await expect.poll(() => fs.existsSync(order) ? fs.readFileSync(order, 'utf8') : '', { timeout: 5_000 }).toBe('line\nbehind\n')
        expect(quit.asked()).toHaveLength(1)
    })

    test('a session opened again after the host went down does not hold the quit back', async () => {
        test.setTimeout(60_000)
        await quit.launch([quit.session('s-1')], true)
        await quit.waitForStarts(['s-1'])
        const first = quit.daemonPid()!
        quit.track(first)
        process.kill(first, 'SIGKILL')
        await expect.poll(() => { const now = quit.daemonPid(); return now !== null && now !== first && alive(now) }, { timeout: 20_000 }).toBe(true)
        await expect(async () => {
            await quit.app.evaluate(({ ipcMain }) => { ipcMain.emit('terminal-input', {}, 's-1', '\r') })
            await expect.poll(async () => (await quit.hosted()).length, { timeout: 3_000 }).toBe(1)
        }).toPass({ timeout: 20_000 })
        const [shell] = await quit.hosted()
        await quit.quit(KEEP)
        expect(quit.asked()).toHaveLength(1)
        expect(alive(shell.pid)).toBe(true)
    })

    test('a Chat message that begins to wait its turn after the dialog was drawn: asked again, with the message in it', async () => {
        test.setTimeout(60_000)
        const id = '00000000-0000-4000-8000-000000158901'
        const transcript = path.join(quit.dir, 'claude', 'projects', quit.dir.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`)
        fs.mkdirSync(path.dirname(transcript), { recursive: true })
        fs.copyFileSync(path.join(__dirname, 'fixtures/transcripts/claude/tools.jsonl'), transcript)
        const command = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')} --transcript ${transcript} --work-ms 60000`
        quit.use(fakeAgentShell(quit.dir).env)
        await quit.launch([{ id: 's-chat', name: 's-chat', cliSessionId: id, cliToolName: 'claude', cliCommand: command }], true)
        await waitForBufferText(quit.page, 's-chat', 'Claude Code (mock)', 20_000)
        const send = (text: string): Promise<{ status: string }> => quit.page.evaluate(
            (words) => (window as unknown as { api: { sendChatMessage: (id: string, text: string) => Promise<{ status: string }> } }).api.sendChatMessage('s-chat', words), text)
        expect((await send('a long turn')).status).toBe('sent')
        await quit.set({ hold: true, answer: KEEP })
        await quit.pressQuit()
        await expect.poll(() => quit.asked().length).toBe(1)
        expect((await send('for the next turn')).status).toBe('queued')
        await quit.releaseDialog()
        await expect.poll(() => quit.asked().length, { timeout: 10_000 }).toBe(2)
        expect(quit.asked()[0].detail).not.toContain('in Chat')
        expect(quit.asked()[1].detail).toContain('1 message in Chat has not been sent. It is lost when the app quits.')
        await quit.releaseDialog()
        await quit.exited()
        expect(quit.asked()).toHaveLength(2)
    })

    test('End pressed while histories are saved ends the session now; one taken back before stays', async () => {
        await quit.launch([quit.session('s-1'), quit.session('s-2')], true, [], { undoSessionEnd: true })
        await quit.waitForStarts(['s-1', 's-2'])
        await quit.app.evaluate(({ ipcMain }, steps) => {
            type Handlers = Map<string, (...args: unknown[]) => unknown>
            const handlers = (ipcMain as unknown as { _invokeHandlers: Handlers })._invokeHandlers
            // as the window does: an end that does not wait for Undo is carried out by it
            const end = (id: string): void => {
                if (!handlers.get('end-session-with-undo')!({}, 'ws', id)) void handlers.get('remove-session')!({}, 'ws', id)
            }
            end('s-1')
            const fsOfApp = process.getBuiltinModule('fs')
            const rename = fsOfApp.renameSync
            let once = false
            fsOfApp.renameSync = ((from: string, to: string) => {
                rename(from, to)
                if (once || !String(to).endsWith('.ans')) return
                once = true
                fsOfApp.appendFileSync(steps, 'ended meanwhile\n')
                end('s-2')
            }) as typeof fsOfApp.renameSync
        }, quit.steps)
        await quit.set({ hold: true, answer: KEEP })
        await quit.pressQuit()
        await expect.poll(() => quit.asked().length).toBe(1)
        await quit.app.evaluate(({ ipcMain }) => {
            (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers.get('undo-session-end')!({}, 's-1')
        })
        await quit.releaseDialog()
        await quit.exited()
        expect(quit.countSteps('ended meanwhile')).toBe(1)
        await expect.poll(() => alive(quit.starts('s-2')[0]), { timeout: 5_000 }).toBe(false)
        expect(alive(quit.starts('s-1')[0])).toBe(true)
        const config = JSON.parse(fs.readFileSync(path.join(quit.userData, 'config.json'), 'utf8'))
        expect(config.endedSessions ?? []).toEqual([])
        expect(config.workspaces.flatMap((w: { sessions: Array<{ id: string }> }) => w.sessions.map((s) => s.id))).not.toContain('s-2')
    })

    test('nothing to keep and nothing to end: the first ask to quit is not held back', async () => {
        await quit.launch([], false, [], { showHomeWorkspace: false })
        await quit.app.evaluate(({ app }, steps) => {
            app.on('before-quit', (event) => process.getBuiltinModule('fs').appendFileSync(steps, `held back: ${event.defaultPrevented}\n`))
        }, quit.steps)
        await quit.pressQuit()
        await quit.exited()
        expect(quit.readSteps().filter((step) => step.startsWith('held back'))).toEqual(['held back: false'])
        expect(quit.asked()).toHaveLength(0)
    })

    test('a host that does not answer, with nothing known in it: asked and warned', async () => {
        await quit.launch([], true, [], { showHomeWorkspace: false })
        await expect.poll(() => quit.daemonPid(), { timeout: 15_000 }).not.toBeNull()
        const daemon = quit.daemonPid()!
        quit.track(daemon)
        await sleep(1_000)
        process.kill(daemon, 'SIGSTOP')
        const asked = await quit.ask('Cancel')
        expect(asked.buttons).toEqual(['Keep Running in Background', 'Quit, Keep Sessions Running', TERMINATE, 'Cancel'])
        expect(asked.detail).toContain('what runs in it now is not known')
        process.kill(daemon, 'SIGCONT')
        await sleep(500)
        await quit.set({ answer: TERMINATE })
        await quit.pressQuit()
        await quit.exited()
        expect(quit.asked(), 'it answers and holds nothing: nothing to ask').toHaveLength(1)
        expect(asked.buttons).not.toEqual(OLD_BUTTONS)
    })
})
