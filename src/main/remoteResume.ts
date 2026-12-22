import { decideAgentCommand, agentResumeInput, type AliasResolver } from '../shared/agentCommand'
import type { RemoteTarget } from '../shared/remoteSession'
import { agyStartCommand } from './AgySessionSync'
import { opencodeStartCommand } from './OpencodeSessionSync'
import { OPENCODE_SESSION_ID } from './transcript/opencodeTranscript'

const CONVERSATION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const ONE_PROGRAM = /^[\w./~-]+$/

/**
 * What to type into a shell another Mac's terminal host just started for this session: its command, or — when a
 * conversation was going on in it before that host restarted — the same command on that conversation.
 * `hasTranscript`: the conversation has something in it; an agent refuses to resume one that was never written.
 */
export function remoteStartCommand(remote: RemoteTarget, hasTranscript: boolean, resolveAlias?: AliasResolver): string | undefined {
    const { command, conversation } = remote
    if (!conversation || !hasTranscript) return command
    const { agent, id } = conversation
    if (agent === 'opencode') return OPENCODE_SESSION_ID.test(id) ? `${opencodeStartCommand(command)} --session ${id}` : command
    if (!CONVERSATION_ID.test(id)) return command
    if (agent === 'agy') return `${agyStartCommand(command)} --conversation ${id}`
    const decision = decideAgentCommand(command, agent, resolveAlias)
    // An alias of the host's is unknown here, but the conversation was found under it: it does start this agent.
    const base = !decision.recognized && command && ONE_PROGRAM.test(command.trim()) ? command.trim() : decision.inputCommand
    return agentResumeInput(base, agent, id)
}
