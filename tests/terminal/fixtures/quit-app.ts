import { _electron as electron, ElectronApplication, Page, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn, spawnSync } from 'child_process'
import { PtyDaemonClient, ptyDaemonPaths } from '../../../src/main/ptyDaemon/PtyDaemonClient'
import type { PtyDaemonTerminalInfo } from '../../../src/main/ptyDaemon/protocol'
import { APP_ROOT, LaunchResult, SeedSession, SeedWorkspace, launchAppWithWorkspaces, writeToTerminal } from '../helpers'

/**
 * ⌘Q with the real quit path (CLIMANAGER_TEST_QUIT_DIALOG, test mode only). Main's `dialog.showMessageBox` answers from
 * `answer`, and every step of the quit is written to a file that outlives the app: `dialog`, `save <file>`, `will-quit`.
 */

export const OLD_BUTTONS = ['Keep Running in Background', 'Terminate All & Quit', 'Cancel']

export interface Asked {
    message: string
    detail: string
    buttons: string[]
    defaultId: number
    cancelId: number
}

export function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** One temporary folder with an app's data, its sessions' pid files and what it wrote while quitting. */
export class QuitApp {
    readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-quit-'))
    readonly steps = path.join(this.dir, 'steps')
    private readonly env: Record<string, string>
    private launched: LaunchResult | null = null
    app!: ElectronApplication
    page!: Page
    userData = ''
    private readonly pids = new Set<number>()

    constructor(extraEnv: Record<string, string> = {}) {
        this.env = {
            CLIMANAGER_HOME: path.join(this.dir, 'manager'),
            CODEX_HOME: path.join(this.dir, 'codex'),
            CLAUDE_CONFIG_DIR: path.join(this.dir, 'claude'),
            CLIMANAGER_TEST_QUIT_DIALOG: '1',
            ...extraEnv
        }
    }

    /** A session whose start command notes the shell it ran in, once per time it is typed. */
    session(id: string, more: Partial<SeedSession> = {}): SeedSession {
        return { id, name: id, initialCommand: `echo $$ >> '${this.startsFile(id)}'`, ...more }
    }

    startsFile(id: string): string {
        return path.join(this.dir, `starts-${id}`)
    }

    /** The shells a session's start command ran in, in order. */
    starts(id: string): number[] {
        try {
            return fs.readFileSync(this.startsFile(id), 'utf8').split('\n').filter(Boolean).map(Number)
        } catch {
            return []
        }
    }

    async launch(sessions: SeedSession[] | SeedWorkspace[], keep: boolean, electronArgs: string[] = [], settings: Record<string, unknown> = {}, more: { appRoot?: string; beforeLaunch?: (userData: string) => Promise<void> } = {}): Promise<void> {
        const workspaces = sessions.length > 0 && 'sessions' in sessions[0]
            ? sessions as SeedWorkspace[]
            : [{ id: 'ws', name: 'QUIT', path: this.dir, sessions: sessions as SeedSession[] }]
        this.launched = await launchAppWithWorkspaces(workspaces, {
            settings: { keepSessionsAcrossRestarts: keep, controlApi: { enabled: true, port: 0 }, ...settings },
            noTerminals: sessions.length === 0,
            env: this.env,
            electronArgs,
            ...more
        })
        this.app = this.launched.app
        this.page = this.launched.page
        this.userData = this.launched.userDataDir
        await this.instrument()
    }

    /** The app opened again on the same data. */
    async relaunch(electronArgs: string[] = []): Promise<void> {
        this.app = await electron.launch({
            args: [...electronArgs, path.join(APP_ROOT, 'out/main/index.js')],
            env: {
                ...process.env, CLIMANGER_TEST_USERDATA: this.userData, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...this.env
            } as Record<string, string>
        })
        let output = ''
        for (const stream of [this.app.process().stdout, this.app.process().stderr]) stream?.on('data', (chunk) => { output += chunk })
        try {
            this.page = await this.app.firstWindow()
        } catch (error) {
            throw new Error(`${error}\nthe app so far (exit ${this.app.process().exitCode}):\n${output.slice(-3_000)}`)
        }
        await this.instrument()
    }

    /** A process of this test's own, ended with it. */
    track(pid: number): void {
        this.pids.add(pid)
    }

    /** More of the environment every launch gets. */
    use(env: Record<string, string>): void {
        Object.assign(this.env, env)
    }

    /** The app started on the same data and quitting by itself while its sessions start (fixtures/quit-at-start.cjs). */
    async startAndQuit(env: Record<string, string>): Promise<void> {
        const child = spawn(require('electron') as unknown as string, ['-r', path.join(__dirname, 'quit-at-start.cjs'), path.join(APP_ROOT, 'out/main/index.js')], {
            env: { ...process.env, CLIMANGER_TEST_USERDATA: this.userData, CLIMANGER_TEST_HEADLESS: '1', ...this.env, ...env },
            stdio: 'ignore'
        })
        this.pids.add(child.pid!)
        await expect.poll(() => child.exitCode !== null || child.signalCode !== null, { timeout: 30_000, message: 'the app quit by itself' }).toBe(true)
    }

    private async instrument(): Promise<void> {
        this.pids.add(this.app.process().pid!)
        await this.app.evaluate(({ app, dialog, ipcMain }, { steps, cwd }) => {
            const fsOfApp = process.getBuiltinModule('fs')
            const note = (step: string): void => fsOfApp.appendFileSync(steps, step + '\n')
            const g = globalThis as unknown as { __quit: { answer: string; hold: boolean; release: (() => void) | null; quitsInSave: number; lateInSave: string | null } }
            g.__quit = { answer: 'Cancel', hold: false, release: null, quitsInSave: 0, lateInSave: null }
            dialog.showMessageBox = (async (...args: unknown[]) => {
                const options = args[args.length - 1] as { buttons?: string[]; cancelId?: number }
                note('dialog ' + JSON.stringify(options))
                if (g.__quit.hold) await new Promise<void>((resolve) => { g.__quit.release = resolve })
                const index = (options.buttons ?? []).findIndex((label) => label.startsWith(g.__quit.answer))
                return { response: index < 0 ? options.cancelId ?? 0 : index, checkboxChecked: false }
            }) as unknown as typeof dialog.showMessageBox
            app.on('before-quit', () => note('before-quit'))
            app.on('will-quit', () => note('will-quit'))
            app.on('quit', () => note('quit'))
            const rename = fsOfApp.renameSync
            fsOfApp.renameSync = ((from: string, to: string) => {
                rename(from, to)
                if (!String(to).endsWith('.ans')) return
                note('save ' + String(to).split('/').pop())
                for (; g.__quit.quitsInSave > 0; g.__quit.quitsInSave--) {
                    note('quit again')
                    app.quit()
                }
                const late = g.__quit.lateInSave
                if (!late) return
                g.__quit.lateInSave = null
                const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
                note('late asked')
                void Promise.resolve().then(() => handlers.get('terminal-create')!({}, late, cwd, 80, 24)).then(() => note('late started'))
            }) as typeof fsOfApp.renameSync
        }, { steps: this.steps, cwd: this.dir })
    }

    readSteps(): string[] {
        try {
            return fs.readFileSync(this.steps, 'utf8').split('\n').filter(Boolean)
        } catch {
            return []
        }
    }

    countSteps(prefix: string): number {
        return this.readSteps().filter((step) => step.startsWith(prefix)).length
    }

    asked(): Asked[] {
        return this.readSteps().filter((step) => step.startsWith('dialog ')).map((step) => JSON.parse(step.slice('dialog '.length)))
    }

    set(values: Partial<{ answer: string; hold: boolean; quitsInSave: number; lateInSave: string }>): Promise<void> {
        return this.app.evaluate((_, next) => {
            Object.assign((globalThis as unknown as { __quit: object }).__quit, next)
        }, values)
    }

    /** The held dialog is answered with what `answer` says now. */
    releaseDialog(): Promise<void> {
        return this.app.evaluate(() => (globalThis as unknown as { __quit: { release: (() => void) | null } }).__quit.release?.())
    }

    /** ⌘Q, asked `times` times in a row. */
    pressQuit(times = 1): Promise<void> {
        return this.app.evaluate(({ app }, n) => {
            setTimeout(() => {
                for (let i = 0; i < n; i++) app.quit()
            }, 0)
        }, times)
    }

    /** ⌘Q answered with a button that leaves the app open: what it asked. */
    async ask(answer = 'Cancel'): Promise<Asked> {
        const before = this.asked().length
        await this.set({ answer })
        await this.pressQuit()
        await expect.poll(() => this.asked().length, { timeout: 10_000 }).toBe(before + 1)
        return this.asked()[before]
    }

    async exited(withinMs = 20_000): Promise<void> {
        const child = this.app.process()
        const gone = (): boolean => child.exitCode !== null || child.signalCode !== null
        for (const until = Date.now() + withinMs; !gone() && Date.now() < until;) await sleep(50)
        if (gone()) return
        // where it hangs, before the test ends it
        const sample = spawnSync('sample', [String(child.pid), '1', '-mayDie'], { encoding: 'utf8' }).stdout
        const mainThread = sample.slice(sample.indexOf('Call graph:')).split('\n').slice(0, 60).map((line) => line.slice(0, 160)).join('\n')
        throw new Error(`the app did not quit in ${withinMs} ms\nsteps:\n${this.readSteps().slice(-12).map((step) => step.slice(0, 200)).join('\n')}\nhost:\n${this.daemonLog().split('\n').slice(-8).join('\n')}\n${mainThread}`)
    }

    /** ⌘Q answered with a button that ends the app; the milliseconds it took. */
    async quit(answer: string, times = 1): Promise<number> {
        await this.set({ answer })
        const started = Date.now()
        await this.pressQuit(times)
        await this.exited()
        return Date.now() - started
    }

    async waitForStarts(ids: string[], timeout = 30_000): Promise<void> {
        for (const id of ids) await expect.poll(() => this.starts(id).length, { timeout, message: `${id} started` }).toBeGreaterThan(0)
        for (const id of ids) for (const pid of this.starts(id)) this.pids.add(pid)
        const daemon = this.daemonPid()
        if (daemon) this.pids.add(daemon)
    }

    daemonPid(): number | null {
        try {
            return Number(fs.readFileSync(path.join(this.userData, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0]) || null
        } catch {
            return null
        }
    }

    /** This app's own Control API: a GET, or a POST with `body`. */
    async api(route: string, body?: object): Promise<{ status: number; text: string }> {
        const { url, token } = JSON.parse(fs.readFileSync(path.join(this.env.CLIMANAGER_HOME, 'control-api.json'), 'utf8')) as { url: string; token: string }
        const answer = await fetch(url + route, {
            method: body ? 'POST' : 'GET',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            ...(body ? { body: JSON.stringify(body) } : {})
        })
        return { status: answer.status, text: await answer.text() }
    }

    daemonLog(): string {
        try {
            return fs.readFileSync(path.join(this.userData, 'pty-daemon', 'daemon.log'), 'utf8')
        } catch {
            return ''
        }
    }

    /** What the terminal host runs now, asked over a connection of its own. */
    async hosted(): Promise<PtyDaemonTerminalInfo[]> {
        const client = new PtyDaemonClient(ptyDaemonPaths(this.userData), { execPath: '/usr/bin/false', entry: 'ptyDaemon.js' })
        const rows = (await client.list()) ?? []
        client.disconnect()
        for (const row of rows) this.pids.add(row.pid)
        return rows.filter((row) => !row.exited)
    }

    /** The pid of the shell a session's terminal shows, asked of the shell itself. */
    async shellOf(id: string): Promise<number> {
        const file = path.join(this.dir, `pid-${id}-${Date.now()}`)
        // Asked again until it answers: what is typed before the app has taken the session over goes nowhere.
        await expect(async () => {
            await writeToTerminal(this.page, id, `echo $$ > '${file}'\r`)
            await expect.poll(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() !== '', { timeout: 2_000 }).toBe(true)
        }, `${id} answers`).toPass({ timeout: 20_000 })
        const pid = Number(fs.readFileSync(file, 'utf8').trim())
        this.pids.add(pid)
        return pid
    }

    async waitForTerminal(id: string): Promise<void> {
        await this.page.waitForFunction(
            (wanted) => Boolean((window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().includes(wanted)),
            id,
            { timeout: 30_000 }
        )
    }

    /** Ends only what this test started: the processes it noted, each of them its app, its host or a shell in them. */
    async dispose(): Promise<void> {
        const daemon = this.daemonPid()
        if (daemon) this.pids.add(daemon)
        for (const pid of this.pids) {
            try {
                process.kill(pid, 'SIGCONT')
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        await sleep(200)
        for (const dir of [this.dir, this.userData]) if (dir) fs.rmSync(dir, { recursive: true, force: true })
    }
}
