import type { SessionPeek, TerminalSession, Workspace } from '../../../shared/types'
import { remoteHostLabel } from '../../../shared/remoteSession'
import { sessionMentionText } from './sessionMentions'

/** What the session is doing, in the Related list's words. '' while unknown. */
export function peekWords(peek: SessionPeek | undefined): string {
    if (!peek) return ''
    if (peek.awaitingInput) return 'waiting for you'
    return { busy: 'working', idle: 'idle', starting: 'starting', exited: 'exited' }[peek.state]
}

/** The lines about the session that go with the message, one fact each. */
export function sessionInfoLines(session: TerminalSession, workspace: Pick<Workspace, 'name' | 'path'>, peek: SessionPeek | undefined): string[] {
    const host = session.remote ? remoteHostLabel(session.remote.host) : null
    // the workspace's folder is on this Mac: a session on another one starts in its own
    const folder = session.remote ? session.remote.cwd : session.cwd || workspace.path
    // read by another agent: «you» would be it
    const state = peek?.awaitingInput ? 'waiting for an answer' : peekWords(peek)
    return [
        `Session: ${sessionMentionText(session)}`,
        ...(folder ? [`Folder: ${folder}${host ? ` on ${host}` : ''}`] : host ? [`Runs on: ${host}`] : []),
        ...(state ? [`Now: ${state}`] : [])
    ]
}

/** The person's words first — a skill such as `/review` only runs at the start of a message — then the session. */
export function sendToAgentText(words: string, info: string[]): string {
    const said = words.trim()
    const about = info.join('\n')
    return said ? `${said}\n\n${about}` : about
}
