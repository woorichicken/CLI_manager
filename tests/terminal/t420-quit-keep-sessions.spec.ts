import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { launchAppWithWorkspaces, closeApp, termText, writeToTerminal, LaunchResult, APP_ROOT } from './helpers'

/**
 * T420 — ⌘Q with sessions in the terminal host (decision 0023): «Quit, Keep N Sessions Running».
 *
 * The test app quits without a dialog; CLIMANAGER_TEST_QUIT_DIALOG=1 (test mode only) brings the real one back, and
 * main's `dialog.showMessageBox` is replaced to record what it asks and pick a button (as T313). A normal quit — not
 * SIGKILL as in T409 — must:
 *  - «Quit, Keep…»: let the host's shells run on; the next app on the same userData takes the same shell over and does
 *    not type the start command again; shells inside the app end;
 *  - «Terminate All & Quit»: end the host's shells and the host;
 *  - Cancel: change nothing (the app and its shells stay, the next ⌘Q asks again);
 *  - switch off, or nothing in the host: the dialog before (three buttons).
 * The native dialog itself is not drawn here.
 */

const OLD_BUTTONS = ['Keep Running in Background', 'Terminate All & Quit', 'Cancel']
const KEEP_LINE = 'They keep running in the background until you open CLI Manager again.'

interface Asked {
    message: string
    detail?: string
    buttons: string[]
    defaultId?: number
    cancelId?: number
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

/** The app also opens its Home workspace's session — count what is open rather than assume one. */
async function openTerminals(page: Page): Promise<number> {
    return page.evaluate(() => (window as unknown as { __termDebug: { ids: () => string[] } }).__termDebug.ids().length)
}

function keepLabel(n: number): string {
    return `Quit, Keep ${n === 1 ? '1 Session' : `${n} Sessions`} Running`
}

function appLine(n: number): string {
    return n === 1
        ? '1 other session runs inside the app itself and ends when it quits.'
        : `${n} other sessions run inside the app itself and end when it quits.`
}

function parentOf(pid: number): number {
    return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)]).toString().trim())
}

async function answerQuitDialogWith(app: ElectronApplication, answer: string): Promise<void> {
    await app.evaluate(({ dialog }, label) => {
        const g = globalThis as unknown as { __t420Asked?: unknown[]; __t420Answer?: string }
        g.__t420Asked ??= []
        g.__t420Answer = label
        dialog.showMessageBox = (async (...args: unknown[]) => {
            const opts = (args.length > 1 ? args[1] : args[0]) as {
                message: string; detail?: string; buttons?: string[]; defaultId?: number; cancelId?: number
            }
            g.__t420Asked!.push({ message: opts.message, detail: opts.detail, buttons: opts.buttons ?? [], defaultId: opts.defaultId, cancelId: opts.cancelId })
            const index = (opts.buttons ?? []).findIndex((b) => b.startsWith(g.__t420Answer ?? ''))
            return { response: index < 0 ? (opts.cancelId ?? 0) : index, checkboxChecked: false }
        }) as unknown as typeof dialog.showMessageBox
    }, answer)
}

async function asked(app: ElectronApplication): Promise<Asked[]> {
    return app.evaluate(() => ((globalThis as unknown as { __t420Asked?: Asked[] }).__t420Asked ?? []) as Asked[])
}

/** ⌘Q's path: app.quit() runs before-quit. Returns what the dialog asked, or null once the app exited. */
async function quitWith(app: ElectronApplication, answer: string, expectExit: boolean): Promise<Asked | null> {
    await answerQuitDialogWith(app, answer)
    const before = (await asked(app)).length
    const proc = app.process()
    const exited = expectExit ? new Promise<void>((resolve) => proc.once('exit', () => resolve())) : null
    await app.evaluate(({ app: electronApp }) => {
        setTimeout(() => electronApp.quit(), 0)
    })
    if (exited) {
        await Promise.race([exited, new Promise((_, reject) => setTimeout(() => reject(new Error('the app did not quit')), 20_000))])
        return null
    }
    await expect.poll(async () => (await asked(app)).length, { timeout: 10_000 }).toBe(before + 1)
    return (await asked(app))[before]
}

test.describe('T420 quit, keep sessions', () => {
    let ctx: LaunchResult | null = null
    let relaunched: ElectronApplication | null = null
    const temps: string[] = []
    const leftovers: number[] = []

    test.afterEach(async () => {
        if (relaunched) await relaunched.close().catch(() => undefined)
        relaunched = null
        if (ctx) {
            await answerQuitDialogWith(ctx.app, 'Terminate All & Quit').catch(() => undefined)
            await closeApp(ctx)
        }
        ctx = null
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* already gone */ }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    async function launchOn(dir: string, keep: boolean, env: Record<string, string>): Promise<LaunchResult> {
        return launchAppWithWorkspaces([{
            id: 'ws',
            name: 'T420WS',
            path: dir,
            sessions: [{ id: 's-1', name: 'first', initialCommand: 'echo T420-INIT-$((3+4))' }]
        }], {
            settings: { keepSessionsAcrossRestarts: keep },
            env: { ...env, CLIMANAGER_TEST_QUIT_DIALOG: '1', CLIMANAGER_TEST_PTY_DAEMON: keep ? '1' : '0' }
        })
    }

    async function shellPidOf(dir: string, id: string, page = ctx!.page): Promise<number> {
        const file = path.join(dir, `pid-${id}-${Date.now()}`)
        await writeToTerminal(page, id, `echo $$ > '${file}'\r`)
        await expect.poll(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() !== '', { timeout: 15_000 }).toBe(true)
        return Number(fs.readFileSync(file, 'utf8').trim())
    }

    test('«Quit, Keep N Sessions Running»: a normal quit leaves the shell running, the next app takes it over', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t420-'))
        temps.push(dir)
        const env = { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') }
        ctx = await launchOn(dir, true, env)
        await expect.poll(() => termText(ctx!.page, 's-1'), { timeout: 20_000 }).toContain('T420-INIT-7')
        const shellPid = await shellPidOf(dir, 's-1')
        const daemonPid = parentOf(shellPid)
        leftovers.push(shellPid, daemonPid)
        expect(daemonPid, 'the shell is the daemon\'s child').not.toBe(ctx.app.process().pid)

        // Cancel first: nothing changes.
        const open = await openTerminals(ctx.page)
        const cancelled = await quitWith(ctx.app, 'Cancel', false)
        expect(cancelled!.buttons, 'every open terminal is the host\'s').toEqual(['Keep Running in Background', keepLabel(open), 'Terminate All & Quit', 'Cancel'])
        expect(cancelled!.detail).not.toContain('inside the app itself')
        expect(cancelled!.defaultId).toBe(0)
        expect(cancelled!.buttons[cancelled!.defaultId!], 'Enter keeps the app running in the background').toBe('Keep Running in Background')
        expect(cancelled!.cancelId).toBe(3)
        expect(cancelled!.detail).toContain(KEEP_LINE)
        expect(cancelled!.detail).toContain('Phone access, Autocron and the AI Control API stop until then')
        await new Promise((resolve) => setTimeout(resolve, 1000))
        expect(ctx.app.process().exitCode, 'Cancel keeps the app').toBeNull()
        expect(alive(shellPid)).toBe(true)
        await writeToTerminal(ctx.page, 's-1', 'echo T420-AFTER-CANCEL-$((1+1))\r')
        await expect.poll(() => termText(ctx!.page, 's-1'), { timeout: 10_000 }).toContain('T420-AFTER-CANCEL-2')

        await quitWith(ctx.app, 'Quit, Keep', true)
        const userDataDir = ctx.userDataDir
        temps.push(userDataDir)
        ctx.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t420-unused-'))
        temps.push(ctx.userDataDir)

        await new Promise((resolve) => setTimeout(resolve, 2000))
        expect(alive(shellPid), 'shell alive after «Quit, Keep…»').toBe(true)
        expect(alive(daemonPid), 'daemon alive after «Quit, Keep…»').toBe(true)

        relaunched = await electron.launch({
            args: [path.join(APP_ROOT, 'out/main/index.js')],
            env: {
                ...process.env,
                CLIMANGER_TEST_USERDATA: userDataDir,
                CLIMANGER_TERM_DEBUG: '1',
                CLIMANGER_TEST_HEADLESS: '1',
                ...env
            } as Record<string, string>
        })
        const next = await relaunched.firstWindow()
        await next.waitForFunction(
            () => Boolean((window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().includes('s-1')),
            undefined,
            { timeout: 30_000 }
        )
        await expect.poll(() => termText(next, 's-1'), { timeout: 30_000 }).toContain('T420-AFTER-CANCEL-2')
        await writeToTerminal(next, 's-1', 'echo T420-PID-$$\r')
        await expect.poll(() => termText(next, 's-1'), { timeout: 10_000 }).toContain(`T420-PID-${shellPid}`)
        const text = await termText(next, 's-1')
        expect(text.match(/T420-INIT-7/g)?.length ?? 0, 'start command not typed again').toBe(1)
        expect(text).not.toContain('Restored from previous session')

        // The relaunched test app quits as before (no dialog): everything ends.
        await relaunched.close()
        relaunched = null
        await expect.poll(() => alive(shellPid), { timeout: 10_000 }).toBe(false)
        await expect.poll(() => alive(daemonPid), { timeout: 15_000 }).toBe(false)
    })

    test('«Terminate All & Quit» still ends the host\'s shells and the host', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t420-term-'))
        temps.push(dir)
        ctx = await launchOn(dir, true, { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') })
        await expect.poll(() => termText(ctx!.page, 's-1'), { timeout: 20_000 }).toContain('T420-INIT-7')
        const shellPid = await shellPidOf(dir, 's-1')
        const daemonPid = parentOf(shellPid)
        leftovers.push(shellPid, daemonPid)
        await quitWith(ctx.app, 'Terminate All & Quit', true)
        await expect.poll(() => alive(shellPid), { timeout: 10_000 }).toBe(false)
        await expect.poll(() => alive(daemonPid), { timeout: 15_000 }).toBe(false)
    })

    test('switch off: the three buttons before; Cancel keeps the app and the next quit asks again', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t420-off-'))
        temps.push(dir)
        ctx = await launchOn(dir, false, { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') })
        await expect.poll(() => termText(ctx!.page, 's-1'), { timeout: 20_000 }).toContain('T420-INIT-7')
        const shellPid = await shellPidOf(dir, 's-1')
        expect(parentOf(shellPid), 'switch off: the app\'s own child').toBe(ctx.app.process().pid)
        const first = await quitWith(ctx.app, 'Cancel', false)
        expect(first!.buttons).toEqual(OLD_BUTTONS)
        expect(first!.defaultId).toBe(0)
        expect(first!.cancelId).toBe(2)
        expect(first!.detail).toBe('What would you like to do?')
        await new Promise((resolve) => setTimeout(resolve, 1000))
        expect(alive(shellPid)).toBe(true)
        const second = await quitWith(ctx.app, 'Cancel', false)
        expect(second!.buttons).toEqual(OLD_BUTTONS)
    })

    test('mixed owners: nothing in the host → the dialog before; then N counts the host only and the app\'s shell ends', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t420-mix-'))
        temps.push(dir)
        const manager = path.join(dir, 'manager')
        const env = { CLIMANAGER_HOME: manager, CODEX_HOME: path.join(dir, 'codex') }
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T420MIX', path: dir, sessions: [{ id: 's-app', name: 'before' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { ...env, CLIMANAGER_TEST_QUIT_DIALOG: '1', CLIMANAGER_TEST_PTY_DAEMON: '0' }
        })
        const { page } = ctx
        const appPid = ctx.app.process().pid!
        const appShell = await shellPidOf(dir, 's-app')
        expect(parentOf(appShell)).toBe(appPid)

        await page.locator('button[title^="Settings"]').first().click()
        const modal = page.locator('.w-\\[800px\\]')
        await modal.getByTestId('settings-category-terminal').click()
        const toggle = modal.locator('[data-setting="keep-sessions-across-restarts"]').getByRole('switch', { name: 'Keep Sessions Across Restarts' })
        await toggle.click()
        await expect(toggle).toHaveAttribute('aria-checked', 'true')
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await expect.poll(() => {
            const config = JSON.parse(fs.readFileSync(path.join(ctx!.userDataDir, 'config.json'), 'utf8'))
            return config.settings?.keepSessionsAcrossRestarts
        }).toBe(true)

        const nothingInHost = await quitWith(ctx.app, 'Cancel', false)
        expect(nothingInHost!.buttons, 'switch on, but every shell is the app\'s').toEqual(OLD_BUTTONS)

        const discovery = JSON.parse(fs.readFileSync(path.join(manager, 'control-api.json'), 'utf8'))
        const api = async (method: string, route: string, body?: unknown): Promise<any> => {
            const res = await fetch(discovery.url + route, {
                method,
                headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            return res.json()
        }
        const opened = await api('POST', '/v1/sessions', { path: dir, name: 'T420NEW' })
        const newId: string = opened.session?.id ?? opened.id
        expect(newId, JSON.stringify(opened)).toBeTruthy()
        const pidFile = path.join(dir, 'pid-new')
        await expect.poll(async () => (await api('POST', `/v1/sessions/${newId}/input`, { text: `echo $$ > '${pidFile}'` })).ok ?? true, { timeout: 15_000 }).toBeTruthy()
        await expect.poll(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim() !== '', { timeout: 15_000 }).toBe(true)
        const daemonShell = Number(fs.readFileSync(pidFile, 'utf8').trim())
        const daemonPid = parentOf(daemonShell)
        leftovers.push(daemonShell, daemonPid)
        expect(daemonPid).not.toBe(appPid)

        await expect.poll(() => openTerminals(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
        const open = await openTerminals(page)
        const mixed = await quitWith(ctx.app, 'Cancel', false)
        expect(mixed!.buttons, 'N counts the host\'s one only').toEqual(['Keep Running in Background', keepLabel(1), 'Terminate All & Quit', 'Cancel'])
        expect(mixed!.detail).toContain(appLine(open - 1))

        await quitWith(ctx.app, 'Quit, Keep', true)
        ctx.userDataDir = (() => {
            temps.push(ctx!.userDataDir)
            const unused = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t420-unused-'))
            temps.push(unused)
            return unused
        })()
        await expect.poll(() => alive(appShell), { timeout: 10_000 }).toBe(false)
        await new Promise((resolve) => setTimeout(resolve, 2000))
        expect(alive(daemonShell), 'the host\'s shell runs on').toBe(true)
        expect(alive(daemonPid)).toBe(true)
    })
})
