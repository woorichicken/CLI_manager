import { _electron as electron, ElectronApplication, Locator, Page, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { LoopProject, LoopState, LoopDetectionConfig } from '../../src/shared/types'
import { WHATS_NEW_IDS } from '../../src/renderer/src/components/WhatsNew/whatsNewItems'

export const SEEN_ALL_WHATS_NEW = { whatsNewSeen: [...WHATS_NEW_IDS] }

/**
 * Shared helpers for Electron terminal pipeline tests.
 *
 * The app is launched with:
 *  - CLIMANGER_TEST_USERDATA → isolated electron-store (never touches real config)
 *  - CLIMANGER_TERM_DEBUG=1  → window.__termDebug instrumentation enabled
 *
 * Workspaces/sessions are seeded by writing config.json before launch, so no
 * native folder dialogs are needed.
 */

export const REPO_ROOT = path.resolve(__dirname, '../..')
/**
 * The checkout whose built app (`out/`) the tests launch. The specs and fixtures stay this one's; pointing
 * CLIMANAGER_TEST_APP_ROOT at an older checkout runs today's specs against its build — how a fix is shown to fail
 * on the code before it without copying specs into that checkout.
 */
export const APP_ROOT = process.env.CLIMANAGER_TEST_APP_ROOT ? path.resolve(process.env.CLIMANAGER_TEST_APP_ROOT) : REPO_ROOT

export interface SeedSession {
    id: string
    name: string
    cwd?: string
    /** The All sessions view's session folder it sits in (seed `sessionFolders` through `config`). */
    sessionFolderId?: string
    /** Typed into the terminal once it exists — what a template session carries. */
    initialCommand?: string
    /** Set together to seed a session that should resume instead of restarting. */
    cliSessionId?: string
    cliToolName?: string
    cliCommand?: string
    /** The session's memo pad (Cmd+J) — page 1. */
    memo?: string
    /** Memo pages after the first. */
    memoPages?: string[]
    memoEditedAt?: number
    /** Pinned to the top of All sessions. */
    isPinned?: boolean
    /** What the session is for (decision 0015) — stored as given, so a test can seed a bad value too. */
    role?: string
    tags?: string[]
    /** The bot this session is (TerminalSession.bot) — an old mark; the app no longer sets one on a session itself. */
    bot?: string
    /** Kept out of the sidebar's lists until a person opens it (TerminalSession.hidden — Autocron's background sessions). */
    hidden?: boolean
    putAway?: string
    /** Runs on another machine over ssh (decision 0018) — a fake host in tests (fixtures/fake-ssh-host.ts). */
    remote?: { host: string; cwd?: string; command?: string }
}

export interface SeedWorkspace {
    createdAt?: number
    id: string
    name: string
    /** Defaults to the repo root. */
    path?: string
    sessions: SeedSession[]
    /** Set to seed a worktree workspace hanging off another workspace. */
    parentWorkspaceId?: string
    branchName?: string
    /** Marks the workspace as registered by the Control API. */
    aiRegistration?: { client: string; since: number; ephemeral?: boolean }
    /** Sidebar folder the workspace sits in (see LaunchOptions.folders). */
    folderId?: string
    /** Marks the Home workspace (its name is `user@host`). */
    isHome?: boolean
    /** Marks a Playground workspace. */
    isPlayground?: boolean
}

export interface TermState {
    viewportY: number
    baseY: number
    length: number
    rows: number
    cols: number
    atBottom: boolean
    /** Text of the first visible row — detects content drifting under a "stable" viewport */
    topLine: string
    bufferType: 'normal' | 'alternate'
    /** xterm's `modes.mouseTrackingMode`: none · x10 · vt200 · drag · any. */
    mouseTracking: string
}

export interface LaunchResult {
    app: ElectronApplication
    page: Page
    userDataDir: string
    pageErrors: string[]
    consoleErrors: string[]
}

export async function launchAppWithSessions(sessions: SeedSession[]): Promise<LaunchResult> {
    return launchAppWithWorkspaces([{ id: 'test-ws', name: 'TestWS', sessions }])
}

export interface LaunchOptions {
    workView?: 'list' | 'tree' | 'teams'
    /** Runs once the app's data folder is made, before the app starts. */
    beforeLaunch?: (userDataDir: string) => Promise<void>
    /** Merged over the default seeded settings. */
    settings?: Record<string, unknown>
    customTemplates?: Array<{ id: string; name: string; icon: string; description: string; command: string }>
    /** Extra environment for the app process (e.g. CLIMANAGER_HOME). */
    env?: Record<string, string>
    /** Sidebar folders, stored in this order. */
    folders?: Array<{ id: string; name: string; isExpanded?: boolean; createdAt: number }>
    /** Extra top-level keys for config.json (e.g. `sessionRelations`), written before launch. */
    config?: Record<string, unknown>
    /** Private files under userData by relative path, written before launch (T772's unreadable webhook settings). */
    userDataFiles?: Record<string, string>
    /** No session is seeded, so no terminal mounts and there is no terminal instrumentation to wait for (T159 first run). */
    noTerminals?: boolean
    /** Another Electron binary (a copy with fuses flipped — T485) and switches before the main script. */
    executablePath?: string
    electronArgs?: string[]
    /** Another checkout's built app to launch instead of APP_ROOT (T762 starts a daemon with an older build). */
    appRoot?: string
}

/** Production recognizes agent executables, so mocks use the same executable names. */
function seededAgentCommand(session: SeedSession, userDataDir: string, index: number): string | undefined {
    const command = session.cliCommand
    const agent = session.cliToolName
    if (!command || !session.cliSessionId || (agent !== 'claude' && agent !== 'codex')) return command
    const scripts = ['chat-mock.cjs', 'claude-mock.cjs', 'agent-mock.cjs', 'loop-mock.cjs', 'replay.cjs']
    const mock = scripts.some(script => {
        const prefix = `node ${path.join(REPO_ROOT, 'scripts/mock-cli', script)}`
        return command === prefix || command.startsWith(prefix + ' ')
    })
    if (!mock) return command
    const bin = path.join(userDataDir, 'mock-agents', String(index))
    fs.mkdirSync(bin, { recursive: true })
    const executable = path.join(bin, agent)
    fs.writeFileSync(executable, `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o755 })
    return `'${executable.replace(/'/g, `'\\''`)}'`
}

/**
 * CLIMANGER_TEST_LANG=ko-KR runs the app in another language: Playwright's `locale` (what toLocaleTimeString
 * writes in the window). LANG, --lang and -AppleLanguages do not change it under Playwright (T122, checked 11-11).
 */
function appLocale(): { locale?: string } {
    return process.env.CLIMANGER_TEST_LANG ? { locale: process.env.CLIMANGER_TEST_LANG } : {}
}

/**
 * Seed more than one workspace — needed whenever a test depends on the shape of
 * the workspace list itself (ordering, worktree children, add/remove).
 */
export async function launchAppWithWorkspaces(workspaces: SeedWorkspace[], options: LaunchOptions = {}): Promise<LaunchResult> {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-test-'))
    const sessions = workspaces.flatMap(w => w.sessions)
    const agentCommands = new Map(sessions.map((session, index) => [session, seededAgentCommand(session, userDataDir, index)]))

    const config = {
        workspaces: workspaces.map((workspace, index) => ({
            id: workspace.id,
            name: workspace.name,
            path: workspace.path ?? REPO_ROOT,
            sessions: workspace.sessions.map(s => ({
                id: s.id,
                name: s.name,
                cwd: s.cwd ?? workspace.path ?? REPO_ROOT,
                type: 'regular',
                ...(s.sessionFolderId ? { sessionFolderId: s.sessionFolderId } : {}),
                ...(s.initialCommand ? { initialCommand: s.initialCommand } : {}),
                ...(s.cliSessionId ? { cliSessionId: s.cliSessionId } : {}),
                ...(s.cliToolName ? { cliToolName: s.cliToolName } : {}),
                ...(agentCommands.get(s) ? { cliCommand: agentCommands.get(s) } : {}),
                ...(s.memo ? { memo: s.memo } : {}),
                ...(s.memoPages ? { memoPages: s.memoPages } : {}),
                ...(s.memoEditedAt ? { memoEditedAt: s.memoEditedAt } : {}),
                ...(s.isPinned ? { isPinned: true } : {}),
                ...(s.role ? { role: s.role } : {}),
                ...(s.tags ? { tags: s.tags } : {}),
                ...(s.bot ? { bot: s.bot } : {}),
                ...(s.hidden ? { hidden: true } : {}),
                ...(s.putAway ? { putAway: s.putAway } : {}),
                ...(s.remote ? { remote: s.remote } : {})
            })),
            // get-workspaces sorts by createdAt, so seeded order has to be encoded here
            createdAt: workspace.createdAt ?? 1700000000000 + index,
            ...(workspace.parentWorkspaceId ? { parentWorkspaceId: workspace.parentWorkspaceId } : {}),
            ...(workspace.branchName ? { branchName: workspace.branchName } : {}),
            ...(workspace.aiRegistration ? { aiRegistration: workspace.aiRegistration } : {}),
            ...(workspace.folderId ? { folderId: workspace.folderId } : {}),
            ...(workspace.isPlayground ? { isPlayground: true } : {}),
            ...(workspace.isHome ? { isHome: true } : {})
        })),
        playgroundPath: userDataDir,
        customTemplates: options.customTemplates ?? [],
        onboarding: SEEN_ALL_WHATS_NEW,
        ...(options.folders ? { folders: options.folders } : {}),
        ...(options.config ?? {}),
        settings: {
            theme: 'dark',
            fontSize: 14,
            defaultShell: 'zsh',
            defaultEditor: 'vscode',
            hasCompletedOnboarding: true,
            portFilter: { enabled: false, minPort: 3000, maxPort: 9000 },
            ignoredPorts: [],
            ignoredProcesses: [],
            portActionLogs: [],
            controlApi: { enabled: false },
            newSessionView: 'terminal',
            showSessionStatus: false,
            tellParentWhenDone: false,
            showAsleepBots: true,
            hooks: {
                enabled: true,
                claudeCode: {
                    enabled: true,
                    detectRunning: true,
                    detectReady: true,
                    detectError: false,
                    showInSidebar: true,
                    autoDismissSeconds: 5
                }
            },
            ...(options.settings ?? {})
        }
    }
    fs.writeFileSync(path.join(userDataDir, 'config.json'), JSON.stringify(config))
    for (const [file, text] of Object.entries(options.userDataFiles ?? {})) {
        fs.mkdirSync(path.dirname(path.join(userDataDir, file)), { recursive: true, mode: 0o700 })
        fs.writeFileSync(path.join(userDataDir, file), text, { mode: 0o600 })
    }
    await options.beforeLaunch?.(userDataDir)

    const app = await electron.launch({
        args: [...(options.electronArgs ?? []), path.join(options.appRoot ?? APP_ROOT, 'out/main/index.js')],
        ...(options.executablePath ? { executablePath: options.executablePath } : {}),
        ...appLocale(),
        env: {
            ...process.env,
            CLIMANGER_TEST_USERDATA: userDataDir,
            CLIMANGER_TERM_DEBUG: '1',
            // Windows stay hidden during tests (set CLIMANGER_TEST_HEADED=1 to watch)
            CLIMANGER_TEST_HEADLESS: process.env.CLIMANGER_TEST_HEADED === '1' ? '0' : '1',
            ...(options.env ?? {})
        } as Record<string, string>
    })

    const page = await app.firstWindow()
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('pageerror', err => pageErrors.push(String(err)))
    page.on('console', msg => {
        if (msg.type() === 'error' || msg.type() === 'warning') {
            consoleErrors.push(msg.text())
        }
    })

    await page.getByText(workspaces[0].name).first().waitFor({ timeout: 30_000 })
    if (!options.noTerminals) await page.waitForFunction(
        (expected: number) => {
            const dbg = (window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug
            return Boolean(dbg && dbg.ids().length >= expected)
        },
        sessions.length,
        { timeout: 30_000 }
    )

    if (options.workView) await page.evaluate(view => localStorage.setItem('work-view', view), options.workView)
    return { app, page, userDataDir, pageErrors, consoleErrors }
}

/** How long a test app gets to quit before it is killed. */
const CLOSE_APP_TIMEOUT_MS = 15_000

/**
 * Quits the test app. A close that throws or hangs used to be swallowed and leave the app running
 * (day-1023: a T1 app stayed at CPU 100% for 7 minutes and playwright stopped) — now its process is killed.
 */
/**
 * Whether main counts the person as looking at the main window, for "Finished — not viewed yet" (T225). Test windows
 * are never shown, so never focused: a spec that turns on Settings › Sidebar "Show Session Status" sets this.
 * `atDesk: false` plays a person away from the Mac (idle past two minutes) with the window still in front.
 */
export async function setMainWindowSeen(result: LaunchResult, focused: boolean, atDesk = true): Promise<void> {
    await result.app.evaluate((_electron, value) => {
        const g = globalThis as { __mainWindowFocused?: boolean; __atDesk?: boolean }
        g.__mainWindowFocused = value.focused
        g.__atDesk = value.atDesk
    }, { focused, atDesk })
}

export async function closeApp(result: LaunchResult, timeoutMs = CLOSE_APP_TIMEOUT_MS): Promise<void> {
    // an app that was already closed (a spec's afterEach reusing the last result) throws here: nothing to kill
    let child: ReturnType<ElectronApplication['process']> | undefined
    try {
        child = result.app.process()
    } catch {
        child = undefined
    }
    let timer: NodeJS.Timeout | undefined
    const closed = await Promise.race([
        Promise.resolve()
            .then(() => result.app.close())
            .then(() => true, () => false),
        new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), timeoutMs)
        })
    ])
    clearTimeout(timer)
    if (!closed && child && child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        console.warn(`[closeApp] the test app (pid ${child.pid}) did not quit; killing it`)
        child.kill('SIGKILL')
    }
    try {
        fs.rmSync(result.userDataDir, { recursive: true, force: true })
    } catch {
        // tmp cleanup is best-effort
    }
}

/** A view the sidebar toolbar's View ▾ offers (view-filter-1127): the workspace folders, or All sessions as a list or a tree. */
export type SidebarView = 'folders' | 'list' | 'tree'

/**
 * Pick a sidebar view from View ▾ and wait until the toolbar names it. Always through the menu, even when
 * that view is on screen: picking List or Tree again closes Threads, as the user's click would.
 */
export async function chooseSidebarView(page: Page, view: SidebarView): Promise<void> {
    const chip = page.getByTestId('sidebar-view-menu')
    await chip.click()
    await page.getByTestId('sidebar-view-menu-list').locator(`[data-view-option="${view}"]`).click()
    await page.locator(`[data-testid="sidebar-view-menu"][data-view="${view}"]`).waitFor()
}

/**
 * What the old header toggle did: folders ↔ All sessions, All sessions in the layout saved last
 * (List unless Tree was picked and Settings shows the tree). Tests written for the toggle use this.
 */
export async function toggleSidebarView(page: Page): Promise<void> {
    const chip = page.getByTestId('sidebar-view-menu')
    if (await chip.getAttribute('data-view') !== 'folders') return chooseSidebarView(page, 'folders')
    await chip.click()
    const menu = page.getByTestId('sidebar-view-menu-list')
    const savedTree = await page.evaluate(() => localStorage.getItem('sidebar-all-sessions-layout') === 'tree')
    const view: SidebarView = savedTree && await menu.locator('[data-view-option="tree"]').count() > 0 ? 'tree' : 'list'
    await menu.locator(`[data-view-option="${view}"]`).click()
    await page.locator(`[data-testid="sidebar-view-menu"][data-view="${view}"]`).waitFor()
}

/**
 * Open the Map tab around `sessionId` as a list — where the header's Related button used to take you (decision 0017;
 * the button left the header 2026-12-02). Safe to call when it is already there: ⌘⇧L is a toggle, so a second press
 * on the same session would send the tab behind.
 *
 * `auto` presses ⌘⇧L (around the session on screen) and, if that is another session, picks `sessionId` from Around ▾.
 * `menu` goes through the sidebar's View ▾ › Map → and Around ▾ only (no keyboard).
 */
export async function openMapAround(page: Page, sessionId: string, via: 'auto' | 'menu' = 'auto'): Promise<void> {
    const map = page.locator('[data-map-page][data-active="true"]')
    const aroundNow = async (): Promise<string | null> => (await map.count()) > 0 ? map.getAttribute('data-map-around') : null
    if (await aroundNow() !== sessionId) {
        if ((await map.count()) === 0 && via === 'auto') {
            await page.keyboard.press('Meta+Shift+L')
            await map.waitFor({ timeout: 3_000 }).catch(() => undefined)
        }
        if ((await map.count()) === 0) {
            await page.getByTestId('sidebar-view-menu').click()
            await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
            await map.waitFor()
        }
        if (await aroundNow() !== sessionId) {
            const scopeButton = map.locator('[data-map-scope-around]')
            const picker = map.locator('[data-map-around-picker]')
            // With nothing in the middle the first press puts the session on screen there; the next opens the picker.
            for (let i = 0; i < 2 && (await picker.count()) === 0; i++) await scopeButton.click()
            await picker.locator(`[data-map-around-option="${sessionId}"]`).click()
            await page.locator(`[data-map-page][data-active="true"][data-map-around="${sessionId}"]`).waitFor()
        }
    }
    const listOption = map.locator('[data-map-view-option="list"]')
    if (await listOption.getAttribute('aria-pressed') !== 'true') await listOption.click()
    await map.locator('[data-related-list]').waitFor()
}

/** The sessions this Mac draws at work because their background agents still run (T2132). */
export function sessionsWithAgents(page: Page): Promise<string[]> {
    return page.evaluate(async () => (await (window as unknown as { api: { getSessionScreenStatuses(): Promise<{ agentsRun?: string[] }> } }).api.getSessionScreenStatuses()).agentsRun ?? [])
}

/** Click a session in the sidebar to make it the active (visible) terminal. */
export async function activateSession(page: Page, name: string): Promise<void> {
    await page.getByText(name, { exact: true }).first().click()
    await page.waitForTimeout(500) // allow visibility flush + resize to settle
}

/** Send input directly to the pty (bypasses keyboard, deterministic). */
export async function writeToTerminal(page: Page, id: string, data: string): Promise<void> {
    await page.evaluate(
        ([sessionId, payload]) => {
            ;(window as unknown as { api: { writeTerminal: (id: string, d: string) => void } }).api
                .writeTerminal(sessionId, payload)
        },
        [id, data]
    )
}

export async function termState(page: Page, id: string): Promise<TermState | null> {
    return page.evaluate(
        (sessionId) =>
            (window as unknown as { __termDebug: { state: (id: string) => TermState | null } })
                .__termDebug.state(sessionId),
        id
    )
}

export async function termText(page: Page, id: string, maxLines?: number): Promise<string> {
    const text = await page.evaluate(
        ([sessionId, max]) =>
            (window as unknown as { __termDebug: { text: (id: string, m?: number) => string | null } })
                .__termDebug.text(sessionId, max as number | undefined),
        [id, maxLines] as [string, number | undefined]
    )
    return text ?? ''
}

export async function scrollTerminal(page: Page, id: string, lines: number): Promise<void> {
    await page.evaluate(
        ([sessionId, n]) =>
            (window as unknown as { __termDebug: { scrollLines: (id: string, n: number) => void } })
                .__termDebug.scrollLines(sessionId, n as number),
        [id, lines] as [string, number]
    )
}

export async function debugCounters(page: Page): Promise<{
    ptyResize: Record<string, number>
    ptyResizeTotal: number
    writeBytes: Record<string, number>
    writeErrors: number
}> {
    return page.evaluate(() =>
        (window as unknown as {
            __termDebug: { counters: () => {
                ptyResize: Record<string, number>
                ptyResizeTotal: number
                writeBytes: Record<string, number>
                writeErrors: number
            } }
        }).__termDebug.counters()
    )
}

export async function resetDebugCounters(page: Page): Promise<void> {
    await page.evaluate(() =>
        (window as unknown as { __termDebug: { resetCounters: () => void } }).__termDebug.resetCounters()
    )
}

/** Poll the buffer tail until it contains `needle` (command completion marker). */
export async function waitForBufferText(
    page: Page,
    id: string,
    needle: string,
    timeoutMs: number,
    tailLines = 80
): Promise<void> {
    const start = Date.now()
    for (;;) {
        const text = await termText(page, id, tailLines)
        if (text.includes(needle)) return
        if (Date.now() - start > timeoutMs) {
            throw new Error(`timeout waiting for "${needle}" in terminal ${id} (last tail:\n${text.slice(-800)})`)
        }
        await page.waitForTimeout(1000)
    }
}

export async function resizeMainWindow(app: ElectronApplication, width: number, height: number): Promise<void> {
    await app.evaluate(
        ({ BrowserWindow }, [w, h]) => {
            const win = BrowserWindow.getAllWindows()[0]
            if (win) win.setSize(w, h)
        },
        [width, height]
    )
}

/** Persist metrics for before/after comparison; label via METRICS_LABEL env. */
export function saveMetrics(name: string, data: unknown): void {
    const label = process.env.METRICS_LABEL || 'current'
    const dir = path.join(REPO_ROOT, 'tests/terminal/results', label)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(data, null, 2))
    // eslint-disable-next-line no-console
    console.log(`[metrics:${name}:${label}]`, JSON.stringify(data))
}

/** Extract strictly-numeric lines (seq output) and report continuity gaps. */
export function analyzeSeqContinuity(bufferText: string): {
    count: number
    first: number | null
    last: number | null
    gaps: Array<{ after: number; expected: number; got: number }>
} {
    const nums: number[] = []
    for (const line of bufferText.split('\n')) {
        const trimmed = line.trim()
        if (/^\d+$/.test(trimmed)) nums.push(Number(trimmed))
    }
    const gaps: Array<{ after: number; expected: number; got: number }> = []
    for (let i = 1; i < nums.length; i++) {
        if (nums[i] !== nums[i - 1] + 1) {
            gaps.push({ after: nums[i - 1], expected: nums[i - 1] + 1, got: nums[i] })
        }
    }
    return { count: nums.length, first: nums[0] ?? null, last: nums[nums.length - 1] ?? null, gaps }
}

// ============================================================================
// Loop Dashboard helpers (Group G-8 additions)
// ============================================================================

export interface LoopSeedProject {
    id: string
    name: string
    path: string
}

export interface LoopSeedSession {
    id: string
    loopProjectId: string
    terminalId: string
    /** default 'claude' */
    cliToolName?: string
    status?: 'running' | 'ready' | 'stopped'
    loopCount?: number
}

export interface LoopLaunchOptions {
    /** Loop projects to seed into config.json */
    loopProjects: LoopSeedProject[]
    /**
     * Loop sessions to seed into config.json.
     *
     * NOTE: Due to a bug in the main process IPC handler for loop-open-terminal
     * (it receives { loopProjectId } as an object but passes it unwrapped to
     * LoopManager.openTerminal(), which expects a plain string), the
     * openLoopTerminal IPC fails silently.  Pre-seeding loopSessions in
     * config.json is the reliable workaround: LoopManager registers them on
     * startup and the LoopDashboard renderer mounts TerminalViews for them.
     */
    loopSessions?: LoopSeedSession[]
    /** Optional override for settings.loopDetection */
    loopDetection?: Partial<LoopDetectionConfig>
}

/**
 * Launch the app with one workspace (needed for app to boot) and the supplied
 * loop projects pre-seeded in config.json.  Returns the main window's Page.
 *
 * The seeded workspace id is 'test-ws'; the seeded loopProjects have
 * sourceWorkspaceId pointing to 'test-ws' by default.
 *
 * No terminal sessions are seeded, so __termDebug.ids() will initially be empty.
 * We wait only for the sidebar text "TestWS" to confirm the renderer loaded.
 */
export async function launchAppForLoop(opts: LoopLaunchOptions): Promise<LaunchResult> {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-loop-test-'))

    const seededLoopProjects = opts.loopProjects.map((p) => ({
        id: p.id,
        name: p.name,
        path: p.path,
        sourceWorkspaceId: 'test-ws',
        createdAt: 1700000000000,
    }))

    const loopDetection: LoopDetectionConfig = {
        countMode: (opts.loopDetection?.countMode as LoopDetectionConfig['countMode']) ?? 'settle',
        debounceMs: opts.loopDetection?.debounceMs ?? 3000,
        ...(opts.loopDetection?.customPattern
            ? { customPattern: opts.loopDetection.customPattern }
            : {}),
    }

    const seededLoopSessions = (opts.loopSessions ?? []).map((s) => ({
        id: s.id,
        loopProjectId: s.loopProjectId,
        terminalId: s.terminalId,
        cliToolName: s.cliToolName ?? 'claude',
        status: s.status ?? 'ready',
        loopCount: s.loopCount ?? 0,
        lastLoopAt: null,
        startedAt: 1700000000000,
    }))

    const config = {
        workspaces: [
            {
                id: 'test-ws',
                name: 'TestWS',
                path: REPO_ROOT,
                sessions: [],
                createdAt: 1700000000000,
            },
        ],
        playgroundPath: userDataDir,
        customTemplates: [],
        onboarding: SEEN_ALL_WHATS_NEW,
        loopProjects: seededLoopProjects,
        loopSessions: seededLoopSessions,
        settings: {
            theme: 'dark',
            fontSize: 14,
            defaultShell: 'zsh',
            defaultEditor: 'vscode',
            hasCompletedOnboarding: true,
            portFilter: { enabled: false, minPort: 3000, maxPort: 9000 },
            ignoredPorts: [],
            ignoredProcesses: [],
            portActionLogs: [],
            controlApi: { enabled: false },
            newSessionView: 'terminal',
            showSessionStatus: false,
            tellParentWhenDone: false,
            showAsleepBots: true,
            loopDetection,
            hooks: {
                enabled: true,
                claudeCode: {
                    enabled: true,
                    detectRunning: true,
                    detectReady: true,
                    detectError: false,
                    showInSidebar: true,
                    autoDismissSeconds: 5,
                },
            },
        },
    }
    fs.writeFileSync(path.join(userDataDir, 'config.json'), JSON.stringify(config))

    const app = await electron.launch({
        args: [path.join(APP_ROOT, 'out/main/index.js')],
        ...appLocale(),
        env: {
            ...process.env,
            CLIMANGER_TEST_USERDATA: userDataDir,
            CLIMANGER_TERM_DEBUG: '1',
            CLIMANGER_TEST_HEADLESS: process.env.CLIMANGER_TEST_HEADED === '1' ? '0' : '1',
        } as Record<string, string>,
    })

    const page = await app.firstWindow()
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(String(err)))
    page.on('console', (msg) => {
        if (msg.type() === 'error' || msg.type() === 'warning') {
            consoleErrors.push(msg.text())
        }
    })

    // Wait for the main window sidebar to appear (no sessions seeded, so skip __termDebug check)
    await page.getByText('TestWS').first().waitFor({ timeout: 30_000 })

    return { app, page, userDataDir, pageErrors, consoleErrors }
}

/**
 * Open the Loop Dashboard tab in the main window (fb-1204 6a5d4ff2 — it was a window of its own, `?mode=loop`) and
 * return the main page, where it is drawn. The request goes the way View ▾ sends one (`requestAppPageTab`); T310
 * presses the header button itself.
 */
export async function openLoopTab(mainPage: Page): Promise<Page> {
    await mainPage.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:loop', title: 'Loop' } })))
    await mainPage.locator('[data-loop-page][data-active="true"]').waitFor({ timeout: 15_000 })
    // let useLoops() and useCrons() read their first state
    await mainPage.waitForTimeout(1000)
    return mainPage
}

/** Brings an open Loop tab back to the front (its tab in the row). */
export async function showLoopTab(mainPage: Page): Promise<void> {
    await mainPage.locator('[data-page-tab="app:loop"]').click()
    await mainPage.locator('[data-loop-page][data-active="true"]').waitFor({ timeout: 10_000 })
}

/**
 * Read the current LoopState via listLoops() IPC from the main window.
 */
export async function getLoopState(page: Page): Promise<LoopState> {
    const result = await page.evaluate(async () => {
        const api = (window as unknown as { api: { listLoops: () => Promise<{ success: boolean; data?: unknown }> } }).api
        return api.listLoops()
    })
    if (!result.success || !result.data) {
        return { projects: [], sessions: [] }
    }
    return result.data as LoopState
}

/**
 * Persist a new LoopDetectionConfig via setLoopConfig() IPC.
 */
export async function setLoopConfig(page: Page, config: LoopDetectionConfig): Promise<void> {
    await page.evaluate(async (cfg) => {
        const api = (window as unknown as { api: { setLoopConfig: (c: unknown) => Promise<unknown> } }).api
        return api.setLoopConfig(cfg)
    }, config as unknown as Record<string, unknown>)
}

/**
 * Poll listLoops() until the session whose terminalId matches the supplied id
 * reports loopCount >= expected, or throw on timeout.
 *
 * @param page        - the main window (the Loop Dashboard is its tab since fb-1204)
 * @param terminalId  - the terminalId of the LoopSession to watch
 * @param expected    - minimum loopCount to wait for
 * @param timeoutMs   - max wait time (default 30 000 ms)
 */
export async function pollLoopCount(
    page: Page,
    terminalId: string,
    expected: number,
    timeoutMs = 30_000
): Promise<void> {
    const start = Date.now()
    let lastCount = -1

    for (;;) {
        const state = await getLoopState(page)
        const session = state.sessions.find((s) => s.terminalId === terminalId)
        lastCount = session?.loopCount ?? 0

        if (lastCount >= expected) return

        if (Date.now() - start > timeoutMs) {
            throw new Error(
                `pollLoopCount: timeout after ${timeoutMs} ms. ` +
                `Expected loopCount >= ${expected} for terminalId=${terminalId}, ` +
                `last observed: ${lastCount} (session: ${JSON.stringify(session ?? null)})`
            )
        }
        await page.waitForTimeout(1000)
    }
}

/** First run (onboarding-1206): the intro film's Skip, then the wizard's «Skip setup» — the Getting started card follows. */
export async function skipFirstRunSetup(page: Page): Promise<void> {
    const skipIntro = page.locator('[data-intro-skip]')
    await skipIntro.waitFor({ state: 'visible', timeout: 30_000 })
    await skipIntro.click()
    await page.locator('[data-wizard-skip-setup]').first().click()
    await page.locator('[data-setup-wizard]').waitFor({ state: 'detached' })
}

/**
 * Shells in the app where a bare `claude` or `codex` is a stub that prints «FAKE-AGENT <name> <args>» and ends —
 * a test that opens agent sessions must never start this Mac's real agent (it would run on the person's login).
 * Pass `env` to launchAppWithWorkspaces; ZDOTDIR puts the stubs first after the login profile has run.
 */
export function fakeAgentShell(root: string): { env: Record<string, string>; bin: string } {
    const bin = path.join(root, 'fake-agents')
    const zdot = path.join(root, 'zdot')
    fs.mkdirSync(bin, { recursive: true })
    fs.mkdirSync(zdot, { recursive: true })
    for (const name of ['claude', 'codex']) {
        fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "FAKE-AGENT ${name} $*"\n`, { mode: 0o755 })
    }
    fs.writeFileSync(path.join(zdot, '.zshrc'), `export PATH="${bin}:$PATH"\n`)
    return { bin, env: { ZDOTDIR: zdot, PATH: `${bin}:${process.env.PATH ?? ''}` } }
}

type ApiCall = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>

/** Asks a session's shell where `claude` and `codex` are; fails the test unless both are fakeAgentShell's stubs. */
export async function expectFakeAgents(api: ApiCall, sessionId: string, bin: string): Promise<void> {
    const check = `[ "$(command -v claude)" = "${bin}/claude" ] && [ "$(command -v codex)" = "${bin}/codex" ] && echo FAKE-AGENTS-$((40+2)) || echo REAL-AGENTS-$((40+2))`
    expect((await api('POST', `/v1/sessions/${sessionId}/input`, { text: check, force: true })).status).toBe(200)
    const output = async (): Promise<string> =>
        ((await api('GET', `/v1/sessions/${sessionId}/output?mode=tail&lines=200`)).json.lines ?? []).join('\n')
    await expect.poll(async () => /(FAKE|REAL)-AGENTS-42/.exec(await output())?.[0] ?? '', { timeout: 20_000 }).toBe('FAKE-AGENTS-42')
}

/** Picks a project in the New session window (its Project box finds as you type — d7290d18). */
export async function pickProject(form: Locator, workspaceId: string): Promise<void> {
    await form.locator('[data-related-new-workspace]').click()
    await form.locator(`[data-project-option="${workspaceId}"]`).click()
    await expect(form.locator('[data-related-new-workspace]')).toHaveAttribute('data-related-new-workspace', workspaceId)
}
