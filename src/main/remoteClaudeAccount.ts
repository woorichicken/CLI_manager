import { isValidClaudeAccountName, type RemoteClaudeAccount } from '../shared/remoteSession'
import type { RemoteHostClaudeAccount } from '../shared/remoteHosts'
import type { AgentSwapRun } from './phone/phoneUsage'

/** The exit code the login shell gives when `aswap` is not on its PATH (runAgentSwapInLoginShell). */
const COMMAND_NOT_FOUND = 127

/**
 * The active account's alias from `aswap status --json` (agent-swap, schema 1), or null. Only the alias is
 * read — the email and usage in the same answer are not kept anywhere.
 */
export function aswapActiveAlias(stdout: string): string | null {
    let data: unknown
    try {
        data = JSON.parse(stdout)
    } catch {
        return null
    }
    if (!data || typeof data !== 'object') return null
    const root = data as { schemaVersion?: unknown; active?: unknown }
    if (root.schemaVersion !== 1 || !root.active || typeof root.active !== 'object') return null
    const alias = (root.active as { alias?: unknown }).alias
    return isValidClaudeAccountName(alias) ? alias : null
}

/**
 * The account a new remote session starts with (decision 0020), decided once, here, from the host entry's
 * choice. «Follow aswap» asks agent-swap on this Mac which account is active now; when it cannot say, the
 * session starts without one and keeps the reason. Never throws: an account never stops a session.
 */
export async function chooseRemoteClaudeAccount(choice: RemoteHostClaudeAccount | undefined, runStatus: AgentSwapRun): Promise<RemoteClaudeAccount | undefined> {
    if (!choice) return undefined
    if (choice.mode === 'fixed') return { via: 'fixed', name: choice.name }
    let stdout: string
    try {
        stdout = await runStatus()
    } catch (error) {
        const code = (error as { code?: unknown }).code
        return { via: 'aswap', note: code === COMMAND_NOT_FOUND ? 'aswap_missing' : 'aswap_failed' }
    }
    const alias = aswapActiveAlias(stdout)
    return alias ? { via: 'aswap', name: alias } : { via: 'aswap', note: 'no_active_alias' }
}
