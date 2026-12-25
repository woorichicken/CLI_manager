import { commandAgent, commandWords, decideAgentCommand, agentResumeInput, lastCommandWords, type AliasResolver } from '../shared/agentCommand'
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

/** The words of a command, and what they become with each alias this Mac knows. */
function readings(words: string[], resolveAlias?: AliasResolver, depth = 0): string[][] {
    const alias = depth < 4 && words.length > 0 ? resolveAlias?.(words[0]) : undefined
    return [words, ...(alias ? readings([...commandWords(alias), ...words.slice(1)], resolveAlias, depth + 1) : [])]
}

/** The agent these words run, by its program's name, and the run as `ps` shows it: no quotes, whichever program starts it. */
function agentRun(words: readonly string[]): { agent: RemoteConversation['agent']; line: string } | null {
    const at = /^(?:.*\/)?(?:node|nodejs|bun)$/.test(words[0] ?? '') ? 1 : 0
    const name = words[at]?.split('/').pop() ?? ''
    const agent = commandAgent(name) ?? (name === 'agy' ? 'agy' : /^opencode(?:\.exe)?$/.test(name) ? 'opencode' : null)
    return agent && { agent, line: [agent, ...words.slice(at + 1)].join(' ').trim().replace(/\s+/g, ' ') }
}

function programAgent(command: string, resolveAlias?: AliasResolver): RemoteConversation['agent'] | null {
    return readings(commandWords(command), resolveAlias).map(agentRun).find((run) => run !== null)?.agent ?? null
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
    // The host has aliases of its own: a name goes there as a name, never as what it stands for on this Mac
    const named = decideAgentCommand(command, agent, (name) => {
        const alias = decideAgentCommand(name, agent, resolveAlias)
        return alias.confident && !alias.stripped ? agent : undefined
    }).inputCommand
    if (named.split(' ')[0] !== agent) return named
    const options = decision.inputCommand.slice(agent.length)
    const read = readAgentCommand(command)
    if (!read) return decision.inputCommand
    if (commandAgent(read.program) === agent) return read.environment + read.program + options
    // An alias of the host's is unknown here, but the conversation was found under it: it does start this agent.
    const hostAlias = !decision.recognized && !read.hasArguments && ONE_PROGRAM.test(read.program)
    return read.environment + (hostAlias ? read.program : decision.inputCommand)
}

/**
 * What to do with the command made ready for a new shell. `ready.conversation` and `conversation`: the saved one
 * (`agent:id`) then and now. `nothing`: another conversation is there by now. `type`: the person's own command, as
 * written. `look`: made into a resume here — only once the shell is seen free (`shellTakesCommand`).
 */
export function launchStep(ready: { command: string | undefined; conversation: string | undefined }, own: string | undefined, conversation: string | undefined): 'type' | 'look' | 'nothing' {
    if (ready.conversation !== conversation) return 'nothing'
    return ready.command === own ? 'type' : 'look'
}

/** How long a resumed agent may take to show itself on the host before «nothing runs here» is believed. */
export const REMOTE_RESUME_GRACE_MS = 20_000
export const AGENT_STARTING_CODE = 'agent_starting'
export const REMOTE_AGENT_STARTING = 'The agent in this session is still starting on the other Mac, so the input was refused. Send it again in a few seconds.'

export interface RemoteStart {
    command: string | undefined
    conversation: string | undefined
    at: number
    /** The new shell the command is for. `mark`: as `ShellWatch.mark`, null once the wait for its agent is over. `typed`: the command once it went in, '' while that is being decided. `inTmux`: the host runs the command itself and nobody asks what is in front there, so the agent's own screen ends the wait. */
    shell?: { mark: string | null; since: number; agent: boolean; typed?: string; inTmux?: true }
}

/** One of the command lines in front is the command this app typed into that shell: its agent is there. Any other may be a helper. */
export function showsTyped(shell: RemoteStart['shell'], front: readonly string[], resolveAlias?: AliasResolver): boolean {
    const typed = readings(commandWords(shell?.typed ?? ''), resolveAlias).flatMap((words) => agentRun(words)?.line ?? [])
    return front.some((line) => typed.includes(agentRun(line.trim().split(/\s+/))?.line ?? ''))
}

/** The command opens an agent, as far as this Mac knows. An agent was seen under it when a conversation was saved. */
export function startsAgent(remote: RemoteTarget, resolveAlias?: AliasResolver): boolean {
    return remote.conversation !== undefined || (remote.command !== undefined && programAgent(remote.command, resolveAlias) !== null)
}

/** The new shell still waits for its agent: what is meant for the agent would be run as a command. */
export function awaitsAgent(shell: RemoteStart['shell'], mark: () => string | null): boolean {
    return shell !== undefined && shell.agent && shell.mark !== null && Date.now() - shell.since < REMOTE_RESUME_GRACE_MS && shell.mark === mark()
}

/** Types the command into its new shell, once, and watches for a command that ended: the shell alone in front again. `type`: false when the terminal did not take it. */
export async function typeRemoteStart(start: RemoteStart, look: boolean, watch: ShellWatch, type: (command: string) => boolean): Promise<void> {
    const { shell, command } = start
    if (!shell || !command || shell.typed !== undefined) return
    shell.typed = ''
    const free = look ? await shellTakesCommand(watch, shell.mark) : shell.mark !== null && watch.mark() === shell.mark
    if (!free) {
        shell.mark = null
        return
    }
    start.at = Date.now()
    shell.typed = command
    const taken = type(command)
    if (shell.mark !== null) shell.mark = taken ? watch.mark() : null
    while (awaitsAgent(shell, () => watch.mark())) {
        if (await shellTakesCommand(watch, shell.mark)) shell.mark = null
    }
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
 * `started`: the mark when the shell was attached.
 */
export async function shellTakesCommand(watch: ShellWatch, started = watch.mark()): Promise<boolean> {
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
