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

/** Most item ids kept as seen — far above the What's new table's length, so a hand-edited store cannot grow it without end. */
const WHATS_NEW_SEEN_LIMIT = 200

export interface OnboardingState {
    mainAgent?: AgentCli
    finishedAt?: number
    skippedAt?: number
    /** Set once at start-up for someone who used the app before the setup wizard existed — they get What's new too */
    existingUserAt?: number
    /** What's new items already shown (their ids) — a later release shows only the ones not in here */
    whatsNewSeen?: string[]
}

export interface OnboardingFinish {
    mainAgent?: AgentCli
    skipped: boolean
}

function readSeen(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) return undefined
    const seen = value.filter((id): id is string => typeof id === 'string' && id.length > 0)
    return [...new Set(seen)].slice(-WHATS_NEW_SEEN_LIMIT)
}

export function readOnboardingState(value: unknown): OnboardingState {
    if (!value || typeof value !== 'object') return {}
    const raw = value as Record<string, unknown>
    const state: OnboardingState = {}
    if (isAgentCli(raw.mainAgent)) state.mainAgent = raw.mainAgent
    if (typeof raw.finishedAt === 'number' && Number.isFinite(raw.finishedAt)) state.finishedAt = raw.finishedAt
    if (typeof raw.skippedAt === 'number' && Number.isFinite(raw.skippedAt)) state.skippedAt = raw.skippedAt
    if (typeof raw.existingUserAt === 'number' && Number.isFinite(raw.existingUserAt)) state.existingUserAt = raw.existingUserAt
    const seen = readSeen(raw.whatsNewSeen)
    if (seen) state.whatsNewSeen = seen
    return state
}

export function finishOnboarding(previous: OnboardingState, finish: OnboardingFinish, now: number): OnboardingState {
    const next: OnboardingState = finish.mainAgent ? { ...previous, mainAgent: finish.mainAgent } : { ...previous }
    if (finish.skipped) next.skippedAt = now
    else next.finishedAt = now
    return next
}

/** Someone who had finished the old welcome before the wizard existed: no wizard record, and not someone who skipped it. */
export function markExistingUser(previous: OnboardingState, completedBefore: boolean, now: number): OnboardingState {
    if (!completedBefore) return previous
    if (previous.finishedAt !== undefined || previous.skippedAt !== undefined || previous.existingUserAt !== undefined) return previous
    return { ...previous, existingUserAt: now }
}

export function markWhatsNewSeen(previous: OnboardingState, ids: readonly string[]): OnboardingState {
    const seen = [...new Set([...(previous.whatsNewSeen ?? []), ...ids.filter((id) => typeof id === 'string' && id.length > 0)])]
    return { ...previous, whatsNewSeen: seen.slice(-WHATS_NEW_SEEN_LIMIT) }
}

/** The What's new items not shown yet, in the table's order. People who finished the setup wizard, or used the app before it, get them; someone who skipped it does not. */
export function unseenWhatsNew(state: OnboardingState, itemIds: readonly string[]): string[] {
    if (state.finishedAt === undefined && state.existingUserAt === undefined) return []
    const seen = new Set(state.whatsNewSeen ?? [])
    return itemIds.filter((id) => !seen.has(id))
}

export function whatsNewDue(state: OnboardingState, itemIds: readonly string[], screen: { sessionShown: boolean; firstRunOpen: boolean; checklistShown: boolean }): boolean {
    return unseenWhatsNew(state, itemIds).length > 0 && screen.sessionShown && !screen.firstRunOpen && !screen.checklistShown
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
