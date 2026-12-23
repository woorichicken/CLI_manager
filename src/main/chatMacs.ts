import { BUILTIN_AGENT_TEMPLATES, type AgentCli } from '../shared/gettingStarted'
import { macSessionName, type ChatMac, type OpenOnMacResult } from '../shared/macMention'
import { remoteHostDestination, type RemoteHost } from '../shared/remoteHosts'
import type { OpenSessionInput, OpenSessionResult } from './ControlApiService'

const agentTemplate = (host: RemoteHost, mainAgent: AgentCli | undefined) => {
    const agent = host.agent ?? mainAgent ?? 'claude'
    return BUILTIN_AGENT_TEMPLATES.find((template) => template.agent === agent) ?? BUILTIN_AGENT_TEMPLATES[0]
}

function accountOf(host: RemoteHost): string | undefined {
    if (!host.claudeAccount) return undefined
    return host.claudeAccount.mode === 'aswap' ? 'follows aswap' : host.claudeAccount.name
}

/** The hosts of Settings › Remote hosts as the message box shows them (63b0b7c9). */
export function chatMacs(hosts: readonly RemoteHost[], mainAgent: AgentCli | undefined): ChatMac[] {
    return hosts
        .filter((host) => remoteHostDestination(host.target) !== null)
        .map((host) => {
            const template = agentTemplate(host, mainAgent)
            const account = template.agent === 'claude' ? accountOf(host) : undefined
            return { id: host.id, name: host.name, enabled: host.enabled, folder: host.defaultCwd ?? '~', agent: template.name, ...(account ? { account } : {}) }
        })
}

export interface OpenOnMacDeps {
    hosts: () => RemoteHost[]
    mainAgent: () => AgentCli | undefined
    /** the project the chat's session is filed in; the new one goes beside it */
    workspaceOf: (sessionId: string) => string | undefined
    open: (input: OpenSessionInput) => Promise<OpenSessionResult>
    /** why the other Mac started nothing, or null */
    startFailure: (sessionId: string) => string | null
    /** why nothing can be typed there now, or null */
    refusal: (sessionId: string) => string | null
    close: (sessionId: string) => void
}

/**
 * `&Mini fix the build` from a chat: a session on that host with the task as its first message, under the session it was
 * written in. The person's own act — no AI mark, no «From …», and the agent of the chat gets no say over the new session.
 * A Mac that starts nothing leaves no session behind: the words go back to the box they were written in.
 */
export async function openOnMac(sessionId: string, hostId: string, task: string, deps: OpenOnMacDeps): Promise<OpenOnMacResult> {
    const host = deps.hosts().find((entry) => entry.id === hostId)
    if (!host) return { status: 'rejected', message: 'That Mac is no longer in Settings › Remote hosts.' }
    if (!task.trim()) return { status: 'rejected', message: `Say what to do on ${host.name}.` }
    const workspaceId = deps.workspaceOf(sessionId)
    if (!workspaceId) return { status: 'rejected', message: 'This session is no longer there.' }
    let opened: OpenSessionResult
    try {
        opened = await deps.open({
            workspaceId,
            host: host.id,
            command: agentTemplate(host, deps.mainAgent()).command,
            name: macSessionName(task),
            prompt: task,
            focus: false,
            aiMark: false,
            byPerson: true,
            openedFrom: sessionId,
            client: 'app'
        })
    } catch (error) {
        return { status: 'rejected', message: error instanceof Error ? error.message : String(error) }
    }
    if (!opened.terminalStarted) {
        const why = deps.startFailure(opened.session.id) ?? 'its terminal did not start in time'
        deps.close(opened.session.id)
        return { status: 'rejected', message: `${why}.` }
    }
    const typed = opened.promptTyped === true || opened.promptRefused?.written === true
    const message = opened.promptSent || opened.promptPending ? 'sent' : typed ? 'unsure' : 'held'
    const why = message === 'held' ? deps.refusal(opened.session.id) : null
    return { status: 'opened', sessionId: opened.session.id, name: opened.session.name, message, ...(why ? { why } : {}) }
}
