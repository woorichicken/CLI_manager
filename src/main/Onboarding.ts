import { spawn } from 'child_process'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { homedir } from 'os'
import { SKILL_NAME, skillInstallPathsFor, type AgentCli, type SkillInstallEnv } from '../shared/gettingStarted'
import {
    finishOnboarding,
    markExistingUser,
    markWhatsNewSeen,
    readOnboardingState,
    skillInstallCommandFor,
    skillInstallFailure,
    type OnboardingFinish,
    type OnboardingState,
    type SkillInstallResult
} from '../shared/onboarding'

export interface OnboardingStoreDeps {
    load(): unknown
    save(state: OnboardingState): void
    now?(): number
}

export class OnboardingStore {
    constructor(private readonly deps: OnboardingStoreDeps) {}

    get(): OnboardingState {
        return readOnboardingState(this.deps.load())
    }

    finish(finish: OnboardingFinish): OnboardingState {
        const next = finishOnboarding(this.get(), finish, this.deps.now?.() ?? Date.now())
        this.deps.save(next)
        return next
    }

    noteExistingUser(completedBefore: boolean): OnboardingState {
        const state = this.get()
        const next = markExistingUser(state, completedBefore, this.deps.now?.() ?? Date.now())
        if (next !== state) this.deps.save(next)
        return next
    }

    whatsNewSeen(ids: readonly string[]): OnboardingState {
        const state = this.get()
        const next = markWhatsNewSeen(state, ids)
        if (state.whatsNewSeen && next.whatsNewSeen?.length === state.whatsNewSeen.length) return state
        this.deps.save(next)
        return next
    }
}

export interface ShellRun {
    code: number | null
    stderr: string
    timedOut: boolean
}

export type InstallShell = (shell: string, script: string, timeoutMs: number, interactive?: boolean) => Promise<ShellRun>

const INSTALL_TIMEOUT_MS = 180_000
const TAIL_LIMIT = 16 * 1024
const NOT_FOUND_EXIT = 127

// stdin closed: `npx` asks «Ok to proceed?» on a cold cache only when it has a terminal; detached so a timeout kills npm's children too
const runLoginShell: InstallShell = (shell, script, timeoutMs, interactive) => new Promise((resolve) => {
    const child = spawn(shell, interactive ? ['-i', '-l', '-c', script] : ['-l', '-c', script], { stdio: ['ignore', 'ignore', 'pipe'], detached: true })
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
        timedOut = true
        try { process.kill(-(child.pid ?? 0), 'SIGKILL') } catch { child.kill('SIGKILL') }
    }, timeoutMs)
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-TAIL_LIMIT) })
    child.on('error', (error) => { clearTimeout(timer); resolve({ code: null, stderr: error.message, timedOut }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stderr, timedOut }) })
})

function lastLine(text: string): string {
    return text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split('\n').map((line) => line.trim()).filter(Boolean).pop() ?? ''
}

export interface SkillInstallerDeps {
    shell: string
    home?: () => string
    env?: () => SkillInstallEnv
    run?: InstallShell
    exists?: (path: string) => boolean
    /** test mode: `ok` writes the skill where the CLI would, `fail:<text>`, `no-npx`, `timeout`, `real` runs it (a fake HOME only); unset refuses */
    fake?: string
    testMode?: boolean
}

export class SkillInstaller {
    private running = false

    constructor(private readonly deps: SkillInstallerDeps) {}

    async install(agent: AgentCli): Promise<SkillInstallResult> {
        if (this.running) return skillInstallFailure('busy')
        if (this.deps.testMode && !this.deps.fake) return skillInstallFailure('refused')
        this.running = true
        try {
            const run = await this.execute(agent)
            if (run.timedOut) return skillInstallFailure('timeout')
            if (run.code === NOT_FOUND_EXIT) return skillInstallFailure('no-npx')
            if (run.code !== 0) return skillInstallFailure('failed', lastLine(run.stderr))
            const found = this.installedPath(agent)
            return found ? { status: 'installed', path: found } : skillInstallFailure('not-found')
        } finally {
            this.running = false
        }
    }

    installedPath(agent: AgentCli): string | null {
        const exists = this.deps.exists ?? existsSync
        return skillInstallPathsFor(agent, this.home(), this.deps.env ? this.deps.env() : process.env).find((path) => exists(path)) ?? null
    }

    private home(): string {
        return this.deps.home?.() ?? homedir()
    }

    private async execute(agent: AgentCli): Promise<ShellRun> {
        if (this.deps.testMode && this.deps.fake !== 'real') return this.fakeRun(agent)
        const run = this.deps.run ?? runLoginShell
        const first = await run(this.deps.shell, skillInstallCommandFor(agent), INSTALL_TIMEOUT_MS)
        // a login shell skips .zshrc, where nvm and similar put npx; the app's terminals are interactive
        if (first.code !== NOT_FOUND_EXIT) return first
        return run(this.deps.shell, skillInstallCommandFor(agent), INSTALL_TIMEOUT_MS, true)
    }

    private fakeRun(agent: AgentCli): ShellRun {
        const fake = this.deps.fake
        if (fake === 'ok') {
            const dir = agent === 'claude' ? '.claude/skills' : agent === 'agy' ? '.gemini/config/skills' : '.agents/skills'
            const file = join(this.home(), dir, SKILL_NAME, 'SKILL.md')
            mkdirSync(dirname(file), { recursive: true })
            writeFileSync(file, `---\nname: ${SKILL_NAME}\n---\n`)
            return { code: 0, stderr: '', timedOut: false }
        }
        if (fake === 'no-npx') return { code: NOT_FOUND_EXIT, stderr: 'zsh: command not found: npx', timedOut: false }
        if (fake === 'timeout') return { code: null, stderr: '', timedOut: true }
        return { code: 1, stderr: fake?.startsWith('fail:') ? fake.slice('fail:'.length) : '', timedOut: false }
    }
}
