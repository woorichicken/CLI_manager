import { isValidClaudeAccountName, REMOTE_CLAUDE_TOKEN_DIR, remoteClaudeAccountLines, shQuote } from './remoteSession'

export const LOCAL_CLAUDE_ACCOUNT_KEY = 'localClaudeAccount'
export const LOCAL_CLAUDE_ACCOUNT_CHANNEL = 'local-claude-account-changed'

export type LocalClaudeAccount = { mode: 'fixed'; name: string }

export type LocalClaudeAccountView = { mode: 'none' } | { mode: 'fixed'; name: string; tokenFile: string; tokenFileFound: boolean }

export function readLocalClaudeAccount(value: unknown): LocalClaudeAccount | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const raw = value as Record<string, unknown>
    return raw.mode === 'fixed' && isValidClaudeAccountName(raw.name) ? { mode: 'fixed', name: raw.name } : null
}

export function checkLocalClaudeAccountInput(value: unknown): LocalClaudeAccount | null | 'bad' {
    if (value === null) return null
    if (!value || typeof value !== 'object' || Array.isArray(value)) return 'bad'
    const raw = value as Record<string, unknown>
    if (raw.mode === 'none') return null
    if (raw.mode === 'fixed' && isValidClaudeAccountName(raw.name)) return { mode: 'fixed', name: raw.name }
    return 'bad'
}

export function localClaudeTokenFile(name: string): string {
    return `~/${REMOTE_CLAUDE_TOKEN_DIR}/token-${name}`
}

export function localClaudeAccountFor(
    session: { remote?: unknown; fromOtherMac?: unknown } | undefined,
    stored: LocalClaudeAccount | null
): string | null {
    if (!stored || session?.remote || session?.fromOtherMac) return null
    return stored.name
}

export function localClaudeAccountShell(name: string | null, shell: string, shellArgs: string[]): { file: string; args: string[] } | null {
    if (!isValidClaudeAccountName(name)) return null
    const lines = remoteClaudeAccountLines({ via: 'fixed', name }, 'this Mac')
    return { file: '/bin/sh', args: ['-c', ['set +x', 'unset CLAUDE_CODE_OAUTH_TOKEN', ...lines, `exec ${[shell, ...shellArgs].map(shQuote).join(' ')}`].join('\n')] }
}
