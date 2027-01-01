/**
 * Settings › Remote hosts (decision 0021): the hosts the app offers for remote sessions, kept in its own
 * list instead of read from ~/.ssh/config. Pure — no Node APIs — so main, the Control API and the renderer
 * check and look up entries with the same rules.
 */
import { AGENT_CLIS, type AgentCli } from './gettingStarted'
import { type SshFailure, isValidClaudeAccountName, isValidRemoteCwd, isValidRemoteHost, parseSshUri, setRemoteHostNames } from './remoteSession'

export interface RemoteHost {
    id: string
    /** What the dialog and the API show and look it up by. One line, unique in the list (case ignored). */
    name: string
    /** As the person typed it: an ssh alias, `user@host`, `host:port` or `user@host:port`. */
    target: string
    /** Folder on the host a new session starts in unless another is typed. Unset = the home folder there. */
    defaultCwd?: string
    /** Off: not offered for new sessions; sessions already open keep running (decision 0021). */
    enabled: boolean
    createdAt: number
    updatedAt?: number
    /**
     * The Claude account new sessions on this host log in as (decision 0021). Unset = none: the agent uses
     * whatever login the host has. The token itself is a file on the host; the app keeps only this choice.
     */
    claudeAccount?: RemoteHostClaudeAccount
    /** What a chat's `&<name> …` starts here (63b0b7c9). Unset = the person's main agent. */
    agent?: AgentCli
    /**
     * `api`: the Control API added it (decision 0021, 2026-12-05). The API edits and deletes only entries it
     * added — the person's own entries are theirs (like decision 0007's workspaces). A mark, kept when the
     * person edits it in Settings; deleting it is always the person's right.
     */
    addedBy?: 'api'
    /**
     * New sessions run in CLI Manager on that host (its terminal daemon, decision 0024 — Preview) instead of tmux.
     * The host needs CLI Manager with «Sessions from other Macs» on. Sessions already open keep where they run.
     */
    runsCliManager?: boolean
}

/** None, the account agent-swap has active on this Mac when a session starts, or one name. */
export type RemoteHostClaudeAccount = { mode: 'aswap' } | { mode: 'fixed'; name: string }

/** Reads an entry's account choice; `none`, unset and anything malformed are none. */
export function readRemoteHostClaudeAccount(value: unknown): RemoteHostClaudeAccount | undefined | 'bad' {
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'object') return 'bad'
    const raw = value as Record<string, unknown>
    if (raw.mode === 'none') return undefined
    if (raw.mode === 'aswap') return { mode: 'aswap' }
    if (raw.mode === 'fixed') return isValidClaudeAccountName(raw.name) ? { mode: 'fixed', name: raw.name } : 'bad'
    return 'bad'
}

/** How many hosts the list keeps. */
export const MAX_REMOTE_HOSTS = 50
export const MAX_REMOTE_HOST_NAME = 64

const isAgent = (value: unknown): value is AgentCli => (AGENT_CLIS as readonly unknown[]).includes(value)

const USER_OR_HOST = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/

/**
 * What ssh is given for a target, or null when it is not one we accept. `host:port` and `user@host:port`
 * become ssh's URI form (`ssh://user@host:2222`) — every ssh call passes the destination as is, so the
 * port reaches all of them. Each part is checked alone: user and host never start with `-` (an ssh option)
 * and hold no shell characters; the port is 1–65535.
 */
export function remoteHostDestination(target: unknown): string | null {
    if (typeof target !== 'string') return null
    const value = target.trim()
    if (!value || value.length > 255) return null
    if (value.startsWith('ssh://')) return parseSshUri(value) ? value : null
    const colon = value.lastIndexOf(':')
    if (colon < 0) return isValidRemoteHost(value) ? value : null
    const left = value.slice(0, colon)
    const port = value.slice(colon + 1)
    if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) return null
    const at = left.indexOf('@')
    const user = at >= 0 ? left.slice(0, at) : undefined
    const host = at >= 0 ? left.slice(at + 1) : left
    if (user !== undefined && (!USER_OR_HOST.test(user) || user.length > 64)) return null
    if (!USER_OR_HOST.test(host)) return null
    const uri = `ssh://${user ? `${user}@` : ''}${host}:${port}`
    return parseSshUri(uri) ? uri : null
}

/** Each entry by the destination a session on it is stored with; of two for one Mac, the one its sessions are listed through, else one that is on. */
export function nameRemoteHosts(hosts: ReadonlyArray<Pick<RemoteHost, 'target' | 'name' | 'enabled' | 'runsCliManager'>>): void {
    const use = ({ enabled, runsCliManager }: Pick<RemoteHost, 'enabled' | 'runsCliManager'>): number => (enabled ? (runsCliManager ? 2 : 1) : 0)
    setRemoteHostNames([...hosts].sort((a, b) => use(b) - use(a)).flatMap(({ target, name }) => {
        const destination = remoteHostDestination(target)
        return destination ? [{ target: destination, name }] : []
    }))
}

/** Why an entry cannot be saved, or null. */
export type RemoteHostInputError = 'bad_name' | 'name_taken' | 'bad_target' | 'bad_cwd' | 'bad_account' | 'bad_agent' | 'too_many'

export interface RemoteHostInput {
    name?: unknown
    target?: unknown
    defaultCwd?: unknown
    enabled?: unknown
    /** `{ mode: 'none' | 'aswap' }` or `{ mode: 'fixed', name }` */
    claudeAccount?: unknown
    runsCliManager?: unknown
    /** an AgentCli; `''` or null = the main agent */
    agent?: unknown
}

/** A person-facing line for each error (Settings shows it under the form). */
export const REMOTE_HOST_ERROR_TEXT: Record<RemoteHostInputError, string> = {
    bad_name: 'Give the host a name (one line, up to 64 characters).',
    name_taken: 'Another host already has this name.',
    bad_target: 'Use an ssh alias, user@host, host:port or user@host:port — letters, digits, . _ - only, not starting with -.',
    bad_cwd: 'The folder must be one line.',
    bad_account: 'An account name is letters, digits, _ and - only — the part after token- in the file name.',
    bad_agent: `The agent is one of ${AGENT_CLIS.join(', ')}, or empty for the main agent.`,
    too_many: `The list keeps at most ${MAX_REMOTE_HOSTS} hosts.`
}

/**
 * Checks an add (`existing` without it) or an edit (`current` given: unset fields keep their value) and
 * returns the fields to store, or the first error.
 */
export function checkRemoteHostInput(
    input: RemoteHostInput,
    existing: RemoteHost[],
    current?: RemoteHost
): { ok: true; fields: Pick<RemoteHost, 'name' | 'target' | 'enabled'> & { defaultCwd?: string; claudeAccount?: RemoteHostClaudeAccount; runsCliManager?: boolean; agent?: AgentCli } } | { ok: false; error: RemoteHostInputError } {
    if (!current && existing.length >= MAX_REMOTE_HOSTS) return { ok: false, error: 'too_many' }
    const rawName = input.name === undefined && current ? current.name : input.name
    const name = typeof rawName === 'string' ? rawName.replace(/\s+/g, ' ').trim() : ''
    if (!name || name.length > MAX_REMOTE_HOST_NAME || /[\0\r\n]/.test(String(rawName))) return { ok: false, error: 'bad_name' }
    if (existing.some((host) => host.id !== current?.id && host.name.toLowerCase() === name.toLowerCase())) {
        return { ok: false, error: 'name_taken' }
    }
    const rawTarget = input.target === undefined && current ? current.target : input.target
    if (remoteHostDestination(rawTarget) === null) return { ok: false, error: 'bad_target' }
    const target = String(rawTarget).trim()
    const rawCwd = input.defaultCwd === undefined && current ? current.defaultCwd : input.defaultCwd
    let defaultCwd: string | undefined
    if (rawCwd !== undefined && rawCwd !== null && rawCwd !== '') {
        if (!isValidRemoteCwd(rawCwd)) return { ok: false, error: 'bad_cwd' }
        const cwd = rawCwd.trim()
        if (cwd && cwd !== '~') defaultCwd = cwd
    }
    const enabled = typeof input.enabled === 'boolean' ? input.enabled : current ? current.enabled : true
    const claudeAccount = input.claudeAccount === undefined && current ? current.claudeAccount : readRemoteHostClaudeAccount(input.claudeAccount)
    if (claudeAccount === 'bad') return { ok: false, error: 'bad_account' }
    const agent = input.agent === undefined ? current?.agent : input.agent === null || input.agent === '' ? undefined : input.agent
    if (agent !== undefined && !isAgent(agent)) return { ok: false, error: 'bad_agent' }
    const runsCliManager = typeof input.runsCliManager === 'boolean' ? input.runsCliManager : Boolean(current?.runsCliManager)
    return { ok: true, fields: { name, target, enabled, ...(defaultCwd ? { defaultCwd } : {}), ...(claudeAccount ? { claudeAccount } : {}), ...(runsCliManager ? { runsCliManager } : {}), ...(agent ? { agent } : {}) } }
}

/** Reads the stored list defensively: entries that are not whole are dropped (config.json can be edited by hand). */
export function readRemoteHosts(value: unknown): RemoteHost[] {
    if (!Array.isArray(value)) return []
    const hosts: RemoteHost[] = []
    for (const raw of value) {
        if (!raw || typeof raw !== 'object') continue
        const entry = raw as Record<string, unknown>
        if (typeof entry.id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(entry.id)) continue
        if (typeof entry.name !== 'string' || !entry.name.trim()) continue
        if (remoteHostDestination(entry.target) === null) continue
        if (hosts.some((host) => host.id === entry.id)) continue
        hosts.push({
            id: entry.id,
            name: entry.name,
            target: String(entry.target),
            ...(typeof entry.defaultCwd === 'string' && isValidRemoteCwd(entry.defaultCwd) && entry.defaultCwd ? { defaultCwd: entry.defaultCwd } : {}),
            enabled: entry.enabled !== false,
            ...(() => {
                const account = readRemoteHostClaudeAccount(entry.claudeAccount)
                return account && account !== 'bad' ? { claudeAccount: account } : {}
            })(),
            createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : 0,
            ...(typeof entry.updatedAt === 'number' ? { updatedAt: entry.updatedAt } : {}),
            ...(entry.addedBy === 'api' ? { addedBy: 'api' as const } : {}),
            ...(entry.runsCliManager === true ? { runsCliManager: true } : {}),
            ...(isAgent(entry.agent) ? { agent: entry.agent } : {})
        })
        if (hosts.length >= MAX_REMOTE_HOSTS) break
    }
    return hosts
}

/**
 * The entry a reference names — its id, then its name (case ignored), then its target or destination as
 * typed. Used by the Control API's `host` and `/v1/hosts/:host`.
 */
export function findRemoteHost(hosts: RemoteHost[], ref: string): RemoteHost | undefined {
    const value = ref.trim()
    if (!value) return undefined
    const lower = value.toLowerCase()
    return hosts.find((host) => host.id === value)
        ?? hosts.find((host) => host.name.toLowerCase() === lower)
        ?? hosts.find((host) => host.target === value || remoteHostDestination(host.target) === value)
}

/** ssh config aliases not yet in the list (by target or destination) — Settings' «Import from ssh config». */
export function importableSshAliases(aliases: string[], hosts: RemoteHost[]): string[] {
    const taken = new Set(hosts.flatMap((host) => [host.target, remoteHostDestination(host.target) ?? '']))
    return aliases.filter((alias) => !taken.has(alias))
}

/** A Check's answer: what the host said, one line each. Never more than these fields leave the host. */
/**
 * The host's bridge probe (decision 0024): `ok`; `no-daemon` — the app is not running or «Sessions from other Macs» is
 * off; `daemon-too-old`; `refused`; `no-answer`; `unknown` — an app too old to probe.
 */
export type CliManagerSessions = 'ok' | 'no-daemon' | 'daemon-too-old' | 'refused' | 'no-answer' | 'unknown'

export interface RemoteHostCheckResult {
    /** ssh got through and the host's login shell ran the check */
    connected: boolean
    /** the host's answer broke off (out of time, or the connection dropped) — what is not here was not asked */
    incomplete?: true
    reason?: SshFailure
    system?: { os: 'Linux'; name: string; cores?: number; memoryBytes?: number; freeDiskBytes?: number }
    git?: string | null
    installCommands?: Partial<Record<'git' | 'tmux' | 'claude' | 'codex', string>>
    /** Why the check stopped and, for a known ssh failure, what to do next. */
    error?: string
    /** CLI Manager's version on the host (decision 0024), null when it is not installed; unset from an older app */
    cliManager?: string | null
    /** What a session from this Mac would get from the host's terminal daemon — set when CLI Manager is there */
    cliManagerSessions?: CliManagerSessions
    /** `tmux -V`'s line, or null when tmux is not installed there */
    tmux?: string | null
    claude?: string | null
    codex?: string | null
    /** Claude's login on the host, from `claude auth status` — `unknown` when claude is missing or said nothing */
    claudeLogin?: 'logged-in' | 'logged-out' | 'unknown'
    /** `authMethod` from `claude auth status` (`claude.ai`, `none`, …) — the email and org stay on the host */
    claudeAuthMethod?: string
    /**
     * The setup tokens on the host (`~/.config/climanager-tokens/token-<name>`) and whether each logs Claude in —
     * from `claude auth status` run with that token; its value never leaves the host. Unset when the host has none.
     */
    claudeTokens?: { name: string; loggedIn: boolean | null }[]
    /** how long the check took, ms */
    tookMs: number
}

/**
 * The host a new remote session goes to (decision 0021). `hostId` (the dialog) must name an entry that is
 * on. `host` (the Control API) is looked up like `findRemoteHost`: an entry that is on gives its destination,
 * one that is off is refused; a value in no entry is passed on as a raw destination (v1.43.0 callers).
 */
export function resolveNewSessionHost(
    hosts: RemoteHost[],
    request: { hostId?: unknown; host?: unknown }
): { ok: true; host: string; hostId?: string; defaultCwd?: string; claudeAccount?: RemoteHostClaudeAccount; via?: 'daemon' } | { ok: false; error: 'unknown_host' | 'host_disabled' } {
    let entry: RemoteHost | undefined
    if (typeof request.hostId === 'string' && request.hostId) {
        entry = hosts.find((host) => host.id === request.hostId)
        if (!entry) return { ok: false, error: 'unknown_host' }
    } else if (typeof request.host === 'string') {
        entry = findRemoteHost(hosts, request.host)
        if (!entry) return { ok: true, host: request.host.trim() }
    } else {
        return { ok: false, error: 'unknown_host' }
    }
    if (!entry.enabled) return { ok: false, error: 'host_disabled' }
    const destination = remoteHostDestination(entry.target)
    if (!destination) return { ok: false, error: 'unknown_host' }
    return {
        ok: true,
        host: destination,
        hostId: entry.id,
        ...(entry.defaultCwd ? { defaultCwd: entry.defaultCwd } : {}),
        ...(entry.claudeAccount ? { claudeAccount: entry.claudeAccount } : {}),
        ...(entry.runsCliManager ? { via: 'daemon' as const } : {})
    }
}

/** What Settings gets back from an add or an edit: the saved entry, or a line saying why not. */
export type RemoteHostSaveResult = { ok: true; host: RemoteHost } | { ok: false; error: RemoteHostInputError | 'not_found'; message: string }
