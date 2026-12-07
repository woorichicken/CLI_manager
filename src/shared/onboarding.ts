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

export function skillInstallCommandFor(agent: AgentCli): string {
    return `npx skills add woorichicken/climanager-session@climanager-session -g -a ${SKILLS_CLI_AGENT[agent]} -y`
}

export function isAgentCli(value: unknown): value is AgentCli {
    return typeof value === 'string' && (AGENT_CLIS as readonly string[]).includes(value)
}

export function defaultMainAgent(statuses: AgentCliStatuses, previous?: AgentCli): AgentCli {
    if (previous) return previous
    return AGENT_CLIS.find((agent) => statuses[agent] === 'installed') ?? 'claude'
}

export type MapIntroState = 'pending' | 'shown'

export interface OnboardingState {
    mainAgent?: AgentCli
    finishedAt?: number
    skippedAt?: number
    mapIntro?: MapIntroState
}

export interface OnboardingFinish {
    mainAgent?: AgentCli
    skipped: boolean
}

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

export function finishOnboarding(previous: OnboardingState, finish: OnboardingFinish, now: number): OnboardingState {
    const next: OnboardingState = finish.mainAgent ? { ...previous, mainAgent: finish.mainAgent } : { ...previous }
    if (finish.skipped) next.skippedAt = now
    else {
        next.finishedAt = now
        if (previous.mapIntro !== 'shown') next.mapIntro = 'pending'
    }
    return next
}

export function mapIntroDue(state: OnboardingState, screen: { sessionShown: boolean; firstRunOpen: boolean; checklistShown: boolean }): boolean {
    return state.mapIntro === 'pending' && screen.sessionShown && !screen.firstRunOpen && !screen.checklistShown
}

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
