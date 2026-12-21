/**
 * First-run "Getting started" checklist and the built-in agent templates (fb-1120b tutorial).
 *
 * The checklist has four steps, each ticked by what actually happened in the app — never by a
 * click on the card: a project folder exists, an agent (Claude Code or Codex) is running in a
 * session, that agent's conversation has a first message, and an AI agent can drive the app (the
 * Control API is running and the `climanager-session` skill is installed). Once a step is seen it
 * stays ticked (latched), so closing the session or removing the folder does not untick it.
 *
 * The state is created only when the welcome screen's Continue is pressed (first run, or the
 * Settings › General "Onboarding" replay). Existing users who never pass the welcome screen again
 * never see the card. A state stored before the fourth step existed has no `withAiStep`: it keeps
 * its three steps, so a person who finished (or closed) the card is not asked again.
 */
import type { TerminalTemplate, Workspace } from './types'

export type GettingStartedStep = 'folder' | 'agent' | 'chat' | 'ai'

export const GETTING_STARTED_STEPS: readonly GettingStartedStep[] = ['folder', 'agent', 'chat', 'ai']

/** The steps a card created before the «Connect an AI agent» step existed has. */
const LEGACY_STEPS: readonly GettingStartedStep[] = ['folder', 'agent', 'chat']

export const SKILL_NAME = 'climanager-session'

/**
 * Where an installed skill shows up (symlinks count): Claude Code, the shared agents folder (Codex, OpenCode),
 * Codex's own, and Antigravity's — `skills add -g -a antigravity` writes to `~/.gemini/config/skills` (skills 1.10.1).
 */
const AGENT_SKILL_DIRS: Record<AgentCli, readonly string[]> = {
    claude: ['.claude/skills'],
    codex: ['.agents/skills', '.codex/skills'],
    agy: ['.gemini/config/skills'],
    opencode: ['.agents/skills', '.config/opencode/skills']
}

export type SkillInstallEnv = Readonly<Record<string, string | undefined>>

function cleanEnvDir(value: string | undefined): string | null {
    const trimmed = value?.trim().replace(/\/+$/, '')
    return trimmed ? trimmed : null
}

export function skillInstallPaths(home: string, env?: SkillInstallEnv): string[] {
    const paths = [...new Set(Object.values(AGENT_SKILL_DIRS).flat())].map((dir) => `${home}/${dir}/${SKILL_NAME}/SKILL.md`)
    const claudeDir = cleanEnvDir(env?.CLAUDE_CONFIG_DIR)
    if (claudeDir) paths.push(`${claudeDir}/skills/${SKILL_NAME}/SKILL.md`)
    const codexHome = cleanEnvDir(env?.CODEX_HOME)
    if (codexHome) paths.push(`${codexHome}/skills/${SKILL_NAME}/SKILL.md`)
    return [...new Set(paths)]
}

export function skillInstallPathsFor(agent: AgentCli, home: string, env?: SkillInstallEnv): string[] {
    const paths = AGENT_SKILL_DIRS[agent].map((dir) => `${home}/${dir}/${SKILL_NAME}/SKILL.md`)
    if (agent === 'claude') {
        const claudeDir = cleanEnvDir(env?.CLAUDE_CONFIG_DIR)
        if (claudeDir) paths.push(`${claudeDir}/skills/${SKILL_NAME}/SKILL.md`)
    }
    if (agent === 'codex') {
        const codexHome = cleanEnvDir(env?.CODEX_HOME)
        if (codexHome) paths.push(`${codexHome}/skills/${SKILL_NAME}/SKILL.md`)
    }
    return [...new Set(paths)]
}

export const CONTROL_API_WARNING = 'Turning it on starts a server on this Mac only (127.0.0.1, token-protected). An agent can then open, read and type into sessions here — including ones you opened.'

/** What the «Connect an AI agent» step looks at right now; not stored — read again on every check. */
export interface AiConnectStatus {
    apiOn: boolean
    skillFound: boolean
}

export interface GettingStartedState {
    /** when the welcome screen was last accepted (ms) */
    startedAt: number
    /** the person closed the card with ✕ */
    dismissed: boolean
    /** steps seen done at least once */
    done: Partial<Record<GettingStartedStep, true>>
    /**
     * Steps already done when the welcome screen was last accepted — a replay (Settings › General ›
     * Show Again) marks them «Already done» instead of asking for them again. Empty on a first run.
     */
    alreadyDone: GettingStartedStep[]
    /** the card was created with the «Connect an AI agent» step; absent on a card stored before it existed */
    withAiStep?: true
    /** live view of that step's two conditions — added by a check for the card, never saved */
    ai?: AiConnectStatus
}

/** The steps this card asks for: all four, or the original three for a card stored before the fourth. */
export function stepsOf(state: Pick<GettingStartedState, 'withAiStep'>): readonly GettingStartedStep[] {
    return state.withAiStep ? GETTING_STARTED_STEPS : LEGACY_STEPS
}

/** Programs with a built-in "+" menu row. The Getting started "agent" step still counts only Claude Code and Codex. */
export type AgentCli = 'claude' | 'codex' | 'agy' | 'opencode'

export const AGENT_CLIS: readonly AgentCli[] = ['claude', 'codex', 'agy', 'opencode']

/** 'unknown' until checked, or when the check itself failed — never drawn as missing. */
export type AgentCliStatus = 'installed' | 'missing' | 'unknown'

export type AgentCliStatuses = Record<AgentCli, AgentCliStatus>

/**
 * The rows the folder's "+" menu always offers above Plain Terminal. They are not stored in
 * `customTemplates`: they never appear in Settings › Templates, never shift the ⌘T number keys,
 * and a fresh install has them without seeding anything.
 */
export const BUILTIN_AGENT_TEMPLATES: readonly (TerminalTemplate & { agent: AgentCli })[] = [
    {
        id: 'builtin-claude-code',
        name: 'Claude Code',
        icon: 'claude',
        description: 'Start Claude Code in this folder',
        command: 'claude',
        agent: 'claude'
    },
    {
        id: 'builtin-codex',
        name: 'Codex',
        icon: 'codex',
        description: 'Start Codex in this folder',
        command: 'codex',
        agent: 'codex'
    },
    {
        id: 'builtin-antigravity',
        name: 'Antigravity',
        icon: 'agy',
        description: 'Start the Antigravity CLI in this folder',
        command: 'agy',
        agent: 'agy'
    },
    {
        id: 'builtin-opencode',
        name: 'OpenCode',
        icon: 'opencode',
        description: 'Start OpenCode in this folder',
        command: 'opencode',
        agent: 'opencode'
    }
]

/** The program a template command starts, when it is plainly `claude …`, `codex …`, `agy …` or `opencode …`. */
export function agentOfCommand(command: string | undefined): AgentCli | null {
    const trimmed = (command ?? '').trim()
    const quoted = /^(['"])(.*?)\1(?:\s|$)/.exec(trimmed)
    const first = quoted ? quoted[2] : trimmed.split(/\s+/)[0] ?? ''
    const name = first.split('/').pop() ?? ''
    return (AGENT_CLIS as readonly string[]).includes(name) ? name as AgentCli : null
}

/** Every built-in program, as 'unknown' — the answer before (or instead of) a shell check. */
export function unknownAgentCliStatuses(): AgentCliStatuses {
    return { claude: 'unknown', codex: 'unknown', agy: 'unknown', opencode: 'unknown' }
}

/**
 * Built-in rows to show: one is left out when the person already has their own template that
 * starts the same program (`claude --model …`), so the menu does not list Claude twice.
 * An alias template (`cldy`) is not recognised here and leaves both rows in.
 */
export function builtinTemplatesFor(custom: readonly TerminalTemplate[], mainAgent?: AgentCli): (TerminalTemplate & { agent: AgentCli })[] {
    const covered = new Set(custom.map((template) => agentOfCommand(template.command)).filter(Boolean))
    const rows = BUILTIN_AGENT_TEMPLATES.filter((template) => !covered.has(template.agent))
    if (!mainAgent) return rows
    return [...rows.filter((row) => row.agent === mainAgent), ...rows.filter((row) => row.agent !== mainAgent)]
}

export function builtinTemplateOf(agent: AgentCli): TerminalTemplate & { agent: AgentCli } {
    return BUILTIN_AGENT_TEMPLATES.find((template) => template.agent === agent) ?? BUILTIN_AGENT_TEMPLATES[0]
}

/** A folder the person added themselves: not Home, Playground, a worktree child or one the Control API registered. */
export function isProjectFolder(workspace: Pick<Workspace, 'isHome' | 'isPlayground' | 'parentWorkspaceId' | 'aiRegistration'>): boolean {
    return !workspace.isHome && !workspace.isPlayground && !workspace.parentWorkspaceId && !workspace.aiRegistration
}

/** A fresh state for an accepted welcome screen; a replay keeps the steps already done and says so. */
export function beginGettingStarted(previous: GettingStartedState | null | undefined, now: number): GettingStartedState {
    const done = { ...(previous?.done ?? {}) }
    return { startedAt: now, dismissed: false, done, alreadyDone: GETTING_STARTED_STEPS.filter((step) => done[step]), withAiStep: true }
}

/** Steps newly seen are added; a step once done stays done. Returns the same object when nothing changed. */
export function latchGettingStarted(state: GettingStartedState, seen: Partial<Record<GettingStartedStep, boolean>>): GettingStartedState {
    const added = stepsOf(state).filter((step) => seen[step] && !state.done[step])
    if (added.length === 0) return state
    const done = { ...state.done }
    for (const step of added) done[step] = true
    return { ...state, done }
}

export function gettingStartedComplete(state: GettingStartedState): boolean {
    return stepsOf(state).every((step) => state.done[step])
}

/** A replay that found every step already done: the card stays as an «all done» note until ✕. */
export function gettingStartedReplayedDone(state: GettingStartedState): boolean {
    return state.alreadyDone.length === stepsOf(state).length
}

/**
 * The card is drawn while a state exists and the person has not closed it, and a step is left —
 * or the replay began with everything done (finishing the last step in this run still hides it).
 */
export function gettingStartedVisible(state: GettingStartedState | null | undefined): state is GettingStartedState {
    return !!state && !state.dismissed && (!gettingStartedComplete(state) || gettingStartedReplayedDone(state))
}

/** Reads a stored value defensively: anything not shaped like a state is no state. */
export function readGettingStartedState(value: unknown): GettingStartedState | null {
    if (!value || typeof value !== 'object') return null
    const raw = value as Record<string, unknown>
    if (typeof raw.startedAt !== 'number' || !Number.isFinite(raw.startedAt)) return null
    const done: Partial<Record<GettingStartedStep, true>> = {}
    const rawDone = raw.done && typeof raw.done === 'object' ? raw.done as Record<string, unknown> : {}
    for (const step of GETTING_STARTED_STEPS) if (rawDone[step] === true) done[step] = true
    const rawAlready = Array.isArray(raw.alreadyDone) ? raw.alreadyDone : []
    const alreadyDone = GETTING_STARTED_STEPS.filter((step) => rawAlready.includes(step) && done[step])
    const state: GettingStartedState = { startedAt: raw.startedAt, dismissed: raw.dismissed === true, done, alreadyDone }
    if (raw.withAiStep === true) state.withAiStep = true
    return state
}
