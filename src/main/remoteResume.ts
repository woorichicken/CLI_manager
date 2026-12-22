import { commandAgent, decideAgentCommand, agentResumeInput, lastCommandWords, type AliasResolver } from '../shared/agentCommand'
import type { RemoteConversation, RemoteTarget } from '../shared/remoteSession'
import { agyStartCommand } from './AgySessionSync'
import { opencodeStartCommand } from './OpencodeSessionSync'
import { OPENCODE_SESSION_ID } from './transcript/opencodeTranscript'

const CONVERSATION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const ONE_PROGRAM = /^[\w./~-]+$/
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
/** What may be run again before the agent: it sets up the shell and starts nothing. */
const PREPARES_SHELL = new Set(['export', 'cd', 'source', '.'])

interface AgentCommand {
    /** `export X=…; ` before the last command, and its own `X=… ` — as written. */
    environment: string
    program: string
    /** The program with its arguments, as written. */
    invocation: string
    hasArguments: boolean
}

function readAgentCommand(command: string): AgentCommand | null {
    const last = lastCommandWords(command)
    if (!last) return null
    const { words } = last
    let at = words[0].text === 'env' ? 1 : 0
    while (at < words.length && ASSIGNMENT.test(words[at].text)) at++
    if (at >= words.length) return null
    const setsUp = preparesOnly(command.slice(0, last.start))
    return {
        environment: (setsUp ? command.slice(0, last.start) : '') + words.slice(0, at).map((word) => word.raw + ' ').join(''),
        program: words[at].raw,
        invocation: words.slice(at).map((word) => word.raw).join(' '),
        hasArguments: words.length > at + 1
    }
}

function preparesOnly(lines: string): boolean {
    const rest = lines.replace(/(?:;|&&)\s*$/, '')
    if (rest === lines) return lines.trim() === ''
    const last = lastCommandWords(rest)
    if (!last) return false
    return (PREPARES_SHELL.has(last.words[0].text) || last.words.every((word) => ASSIGNMENT.test(word.text))) && preparesOnly(rest.slice(0, last.start))
}

function programAgent(command: string, resolveAlias?: AliasResolver): RemoteConversation['agent'] | null {
    const known = commandAgent(command, resolveAlias)
    if (known) return known
    const name = readAgentCommand(command)?.program.split('/').pop()
    return name === 'agy' || name === 'opencode' ? name : null
}

/**
 * What to type into a shell another Mac's terminal host just started for this session: its command, or — when a
 * conversation was going on in it before that host restarted — the same command on that conversation.
 * `hasTranscript`: the conversation has something in it; an agent refuses to resume one that was never written.
 * The person may have changed agents since: the conversation's agent opens it, never the command's.
 */
export function remoteStartCommand(remote: RemoteTarget, hasTranscript: boolean, resolveAlias?: AliasResolver): string | undefined {
    const { command, conversation } = remote
    if (!conversation || !hasTranscript) return command
    const { agent, id } = conversation
    if (!(agent === 'opencode' ? OPENCODE_SESSION_ID : CONVERSATION_ID).test(id)) return command
    const asked = command ? programAgent(command, resolveAlias) : null
    const own = asked === null || asked === agent ? command : undefined
    if (agent === 'opencode' || agent === 'agy') {
        const read = own ? readAgentCommand(own) : null
        const start = agent === 'agy' ? `${agyStartCommand(read?.invocation)} --conversation ${id}` : `${opencodeStartCommand(read?.invocation)} --session ${id}`
        return (read?.environment ?? '') + start
    }
    return agentResumeInput(own ? resumableCommand(own, agent, resolveAlias) : agent, agent, id)
}

function resumableCommand(command: string, agent: 'claude' | 'codex', resolveAlias?: AliasResolver): string {
    const decision = decideAgentCommand(command, agent, resolveAlias)
    if (decision.confident) return decision.inputCommand
    const read = readAgentCommand(command)
    if (!read) return agent
    if (commandAgent(read.program) === agent) return read.environment + read.program
    // An alias of the host's is unknown here, but the conversation was found under it: it does start this agent.
    const hostAlias = !decision.recognized && !read.hasArguments && ONE_PROGRAM.test(read.program)
    return read.environment + (hostAlias ? read.program : agent)
}

/** A conversation picked by id or as the last one. `-c`·`-r` are Claude's; Codex's `-c key=value` is a setting. */
const NAMES_CONVERSATION = /(?:^|\s)(?:--resume|--continue|--conversation|--session|--session-id|--last|resume|fork)(?=[\s=]|$)|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\bses_[A-Za-z0-9]/i
const CLAUDE_SHORT_RESUME = /\s-[cr](?=\s*$|\s+[^\s=]+(?:\s|$))/

/**
 * What to do with the command made ready for a new shell. `ready.conversation` and `conversation`: the saved one
 * (`agent:id`) then and now. `type`: the person's own command, naming no conversation, with nothing changed since.
 * `look`: only once the shell is seen free (`shellTakesCommand`). `nothing`: another conversation is there by now.
 */
export function launchStep(ready: { command: string | undefined; conversation: string | undefined }, own: string | undefined, conversation: string | undefined): 'type' | 'look' | 'nothing' {
    if (ready.conversation !== conversation) return 'nothing'
    const { command } = ready
    if (command === own && !(command && (NAMES_CONVERSATION.test(command) || CLAUDE_SHORT_RESUME.test(command)))) return 'type'
    return 'look'
}

export interface ShellWatch {
    /** What must stay as it is: the pty, the saved conversation, and that nobody typed. Null once the shell is gone. */
    mark(): string | null
    /** The shell is the only program in front in that pty, asked on its Mac; null when that could not be read. */
    shellInFront(): Promise<boolean | null>
    outputs(): number
    wait(ms: number): Promise<void>
}

const SHELL_STEP_MS = 500
const SHELL_LOOKS = 16

/**
 * Resolves true once a command may be typed into the shell that was just started: the shell alone is in front, twice in
 * a row with nothing printed between — a login profile may still start a program of its own, and the person may open
 * another conversation, and a command typed into either is sent as a prompt. False: type nothing.
 */
export async function shellTakesCommand(watch: ShellWatch): Promise<boolean> {
    const started = watch.mark()
    if (started === null) return false
    let quietSince: number | null = null
    for (let look = 0; look < SHELL_LOOKS; look++) {
        await watch.wait(SHELL_STEP_MS)
        const outputs = watch.outputs()
        const free = await watch.shellInFront()
        if (watch.mark() !== started) return false
        if (free !== true || watch.outputs() !== outputs) quietSince = null
        else if (quietSince === outputs) return true
        else quietSince = outputs
    }
    return false
}
