import type { ChatAgent } from '../../../shared/conversation'
import { drawnState, type SessionPeek, type TerminalSession, type Workspace } from '../../../shared/types'
import { remoteHostLabel } from '../../../shared/remoteSession'
import { SKILL_CHARS_MAX, SKILL_LINES_MAX } from '../../../shared/replyTo'
import { sessionMentionText } from './sessionMentions'

/** What the session is doing, in the Related list's words. '' while unknown. */
export function peekWords(peek: SessionPeek | undefined): string {
    if (!peek) return ''
    if (peek.awaitingInput) return 'waiting for you'
    return drawnState({ busy: 'working', idle: 'idle', starting: 'starting', exited: 'exited' }[peek.state], peek.agentsRun)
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
export function sendToAgentText(words: string, info: string[], agent: ChatAgent | null): string {
    const said = words.trim()
    if (agent === 'claude' && /^\/[\p{L}\p{N}_:.-]+(?=\s|$)/u.test(said)) {
        const compact = said + '\n' + info.map(line => line.replace(/[\r\n]+/g, ' ')).join(' · ')
        if (compact.length <= SKILL_CHARS_MAX && compact.split(/\r\n?|\n/).length <= SKILL_LINES_MAX) return compact
    }
    const about = info.join('\n')
    return said ? `${said}\n\n${about}` : about
}
