/**
 * First run (onboarding-1206): a full-screen film, then a four-step setup wizard — the agent the person uses
 * most, a project folder, the AI Control API with the `climanager-session` skill, the phone. «Skip setup»
 * leaves the wizard and shows the Getting started card instead (`shared/gettingStarted.ts`); finishing it opens
 * a session of that agent in that folder and, once, a tip that shows the Map.
 *
 * Kept in its own store key (`onboarding`), not in `settings`: the Settings window writes `settings` back whole
 * from its own copy, and the wizard turns things on (the API, the phone) that main saves there meanwhile.
 */
import { AGENT_CLIS, type AgentCli, type AgentCliStatuses } from './gettingStarted'

/** What the `skills` CLI (1.10.1) calls each agent in `-a` — checked in its agent table, not guessed from our names. */
export const SKILLS_CLI_AGENT: Record<AgentCli, string> = {
    claude: 'claude-code',
    codex: 'codex',
    agy: 'antigravity',
    opencode: 'opencode'
}

export const AGENT_NAMES: Record<AgentCli, string> = {
    claude: 'Claude Code',
    codex: 'Codex',
    agy: 'Antigravity',
    opencode: 'OpenCode'
}

/** The command the wizard's «Install» runs in a login shell, and «Copy instead» copies. */
export function skillInstallCommandFor(agent: AgentCli): string {
    return `npx skills add woorichicken/climanager-session@climanager-session -g -a ${SKILLS_CLI_AGENT[agent]} -y`
}

export function isAgentCli(value: unknown): value is AgentCli {
    return typeof value === 'string' && (AGENT_CLIS as readonly string[]).includes(value)
}

/** The card the wizard selects first: the person's earlier answer, else the first agent found installed, else Claude Code. */
export function defaultMainAgent(statuses: AgentCliStatuses, previous?: AgentCli): AgentCli {
    if (previous) return previous
    return AGENT_CLIS.find((agent) => statuses[agent] === 'installed') ?? 'claude'
}

/** `pending`: the wizard was finished and the Map tip is owed; `shown`: it appeared once — never again. */
export type MapIntroState = 'pending' | 'shown'

export interface OnboardingState {
    mainAgent?: AgentCli
    /** when the wizard was last finished (ms) */
    finishedAt?: number
    /** when «Skip setup» was last pressed (ms) */
    skippedAt?: number
    mapIntro?: MapIntroState
}

export interface OnboardingFinish {
    mainAgent: AgentCli
    /** true: «Skip setup» — the Getting started card takes over */
    skipped: boolean
}

/** Reads a stored value defensively: a field not shaped right is left out. */
export function readOnboardingState(value: unknown): OnboardingState {
    if (!value || typeof value !== 'object') return {}
    const raw = value as Record<string, unknown>
    const state: OnboardingState = {}
    if (isAgentCli(raw.mainAgent)) state.mainAgent = raw.mainAgent
    if (typeof raw.finishedAt === 'number' && Number.isFinite(raw.finishedAt)) state.finishedAt = raw.finishedAt
    if (typeof raw.skippedAt === 'number' && Number.isFinite(raw.skippedAt)) state.skippedAt = raw.skippedAt
    if (raw.mapIntro === 'pending' || raw.mapIntro === 'shown') state.mapIntro = raw.mapIntro
    return state
}

/**
 * The state after the wizard ends. The agent is kept either way (the + menu puts it first). Finishing owes the
 * Map tip unless it was already shown; skipping does not owe it — that person gets the checklist.
 */
export function finishOnboarding(previous: OnboardingState, finish: OnboardingFinish, now: number): OnboardingState {
    const next: OnboardingState = { ...previous, mainAgent: finish.mainAgent }
    if (finish.skipped) next.skippedAt = now
    else {
        next.finishedAt = now
        if (previous.mapIntro !== 'shown') next.mapIntro = 'pending'
    }
    return next
}

/**
 * The Map tip shows once the person is in: owed, a session is on screen, and nothing else of the first run
 * (the film, the wizard, the checklist card) is up.
 */
export function mapIntroDue(state: OnboardingState, screen: { sessionShown: boolean; firstRunOpen: boolean; checklistShown: boolean }): boolean {
    return state.mapIntro === 'pending' && screen.sessionShown && !screen.firstRunOpen && !screen.checklistShown
}

/** Why an «Install» did not install. `no-npx`: no Node.js in the login shell; `not-found`: it ran, but no SKILL.md appeared. */
export type SkillInstallFailure = 'no-npx' | 'timeout' | 'failed' | 'not-found' | 'busy' | 'refused'

export type SkillInstallResult =
    | { status: 'installed'; path: string }
    | { status: 'failed'; reason: SkillInstallFailure; message: string }

const FAILURE_TEXT: Record<SkillInstallFailure, string> = {
    'no-npx': 'npx was not found in your shell — install Node.js, or copy the command and run it later.',
    timeout: 'The install did not finish in time.',
    failed: 'The install command failed.',
    'not-found': 'The command finished, but the skill did not appear where CLI Manager looks for it.',
    busy: 'An install is already running.',
    refused: 'Installing is turned off in this run of the app.'
}

export function skillInstallFailure(reason: SkillInstallFailure, detail?: string): SkillInstallResult {
    const text = FAILURE_TEXT[reason]
    return { status: 'failed', reason, message: detail ? `${text} ${detail}` : text }
}
