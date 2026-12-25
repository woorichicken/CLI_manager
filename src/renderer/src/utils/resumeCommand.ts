import { TerminalSession } from '../../../shared/types'
import { decideAgentCommand, opencodeStartCommand, type AliasResolver } from '../../../shared/agentCommand'

/**
 * A read-only restart command: known options and aliases survive, a definite
 * prompt is removed, and of uncertain syntax only what agentCommand.ts could read is kept. Main
 * applies the same policy immediately before input, with its loaded aliases.
 */
export function resumeCommandFor(
    session: Pick<TerminalSession, 'cliSessionId' | 'cliToolName' | 'cliCommand'>,
    resolveAlias?: AliasResolver
): string | undefined {
    // OpenCode: main types its stored start command with `--session` (get-session-resume-command)
    if (session.cliToolName === 'opencode') return session.cliSessionId && /^ses_[A-Za-z0-9]{1,64}$/.test(session.cliSessionId) ? `${opencodeStartCommand(session.cliCommand)} --session ${session.cliSessionId}` : undefined
    if (!session.cliSessionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(session.cliSessionId)) return undefined
    // agy: main types its stored start command with `--conversation` (get-session-resume-command)
    if (session.cliToolName === 'agy') return `agy --conversation ${session.cliSessionId}`
    if (session.cliToolName !== 'claude' && session.cliToolName !== 'codex') return undefined
    const command = decideAgentCommand(session.cliCommand, session.cliToolName, resolveAlias).inputCommand
    return session.cliToolName === 'codex'
        ? `${command} resume ${session.cliSessionId}`
        : `${command} --resume ${session.cliSessionId}`
}
