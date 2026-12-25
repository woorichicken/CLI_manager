import { lstat, open, readdir, realpath } from 'fs/promises'
import { basename, join } from 'path'
import type { TerminalSession } from '../shared/types'
import type {
    AgentConversationConnectInput, AgentConversationConnectResult, AgentConversationFront,
    AgentConversationItem, AgentConversationLink, AgentConversationList, ConversationAgent
} from '../shared/conversation'
import { claudeProjectSlug } from './TranscriptReader'
import { parseClaudeTranscript } from './transcript/claudeTranscript'
import { parseCodexTranscript } from './transcript/codexTranscript'
import { maskSecretLines } from './maskSecrets'
import { parseCodexRolloutHead } from './CodexSessionLocator'
import { agentResumeInput, decideAgentCommand, type AgentCommandDecision, type AliasResolver } from '../shared/agentCommand'
import { remoteHostLabel } from '../shared/remoteSession'
import { cutText } from '../shared/cutText'
export { commandAgent, decideAgentCommand, normalizeAgentCommand } from '../shared/agentCommand'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LIST_LIMIT = 30
const HEAD_LIMIT = 2000
const DAY_LIMIT = 90
const DAY_MS = 86_400_000
const CODEX_HEAD = 512 * 1024
const CLAUDE_HEAD = 64 * 1024

export class AgentConversationError extends Error {
    constructor(public readonly status: number, public readonly code: string, message: string,
        public readonly details?: { runningId?: string | null; linkedTo?: AgentConversationLink }) {
        super(message)
    }
}

export interface AgentConversationsDeps {
    sessions: () => TerminalSession[]
    foreground: (sessionId: string) => Promise<AgentConversationFront>
    update: (sessionId: string, values: { cliSessionId: string; cliToolName: ConversationAgent; cliCommand: string }) => void
    write: (sessionId: string, data: string) => void
    /** Rejects connects while a startup restore owns this terminal's next input. */
    beforeConnect?: (sessionId: string) => void
    /** The conversation is about to be linked: a session that waits to end lets go of it first (decision 0036). */
    beforeLink?: (conversationId: string) => void
    /** Flushes and rejects questions or a nonempty input line before any mutation. */
    beforeResume: (sessionId: string) => Promise<void>
    /** The line is still empty, asked with nothing awaited before the command is typed. Throws when it is not. */
    beforeInput?: (sessionId: string) => void
    /** Retained for source compatibility; manual connect never invokes startup polling. */
    waitForAgent?: (sessionId: string, agent: ConversationAgent, conversationId: string) => Promise<boolean>
    resolveAlias?: (name: string) => string | undefined
    forget?: (sessionId: string) => void
    codexHome: () => string
    claudeConfigDir: () => string
    now?: () => number
}

interface Candidate extends Omit<AgentConversationItem, 'startedHere' | 'linkedTo'> { cwd: string }
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const canonical = async (cwd: string): Promise<string> => { try { return await realpath(cwd) } catch { return cwd } }
const names = async (dir: string): Promise<string[]> => { try { return await readdir(dir) } catch { return [] } }
const yieldTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const matchesId = (name: string, id: string): boolean => name.toLowerCase().endsWith(`-${id.toLowerCase()}.jsonl`) || (name.endsWith('.jsonl') && name.toLowerCase().includes(`-${id.toLowerCase()}_`))

/** Lists local conversations and validates manual links, shared by IPC and the Control API. */
export class AgentConversations {
    private readonly connecting = new Map<string, Promise<unknown>>()

    constructor(private readonly deps: AgentConversationsDeps) {}

    async list(sessionId: string): Promise<AgentConversationList> {
        const session = this.session(sessionId)
        const cwd = await canonical(session.cwd)
        const front = await this.deps.foreground(sessionId)
        const found: Candidate[] = []
        let truncated = false
        let heads = 0
        const now = this.deps.now?.() ?? Date.now()
        const dirs = await this.codexDays()
        for (const dir of dirs) {
            if (now - dayTimestamp(dir) >= DAY_LIMIT * DAY_MS) { truncated = true; break }
            for (const name of (await names(dir)).sort().reverse()) {
                if (!name.endsWith('.jsonl')) continue
                if (++heads > HEAD_LIMIT) { truncated = true; break }
                const item = await readCandidate(join(dir, name), 'codex', cwd)
                if (item && await canonical(item.cwd) === cwd) found.push(item)
            }
            await yieldTurn()
            if (heads > HEAD_LIMIT || found.length >= LIST_LIMIT) { truncated = true; break }
        }
        const project = join(this.deps.claudeConfigDir(), 'projects', claudeProjectSlug(session.cwd))
        // A real-path alias may have its own project folder in Claude's tree.
        const projects = [...new Set([project, join(this.deps.claudeConfigDir(), 'projects', claudeProjectSlug(cwd))])]
        let claudeHeads = 0
        for (const folder of projects) {
            for (const name of await names(folder)) {
                if (!UUID.test(name.slice(0, -6)) || !name.endsWith('.jsonl')) continue
                if (++claudeHeads > HEAD_LIMIT) { truncated = true; break }
                const item = await readCandidate(join(folder, name), 'claude')
                if (item && await canonical(item.cwd) === cwd) found.push(item)
            }
            await yieldTurn()
        }
        const unique = [...new Map(found.map((item) => [`${item.agent}:${item.id}`, item])).values()]
        unique.sort((a, b) => b.updatedAt - a.updatedAt)
        return {
            cwd: session.cwd,
            front: { kind: front.kind, runningId: front.runningId, startedAt: front.startedAt },
            current: (session.cliToolName === 'claude' || session.cliToolName === 'codex') && session.cliSessionId
                ? { agent: session.cliToolName, id: session.cliSessionId } : null,
            items: unique.slice(0, LIST_LIMIT).map(({ cwd: _cwd, ...item }) => ({
                ...item, startedHere: startsHere(front, item), linkedTo: this.linkedTo(sessionId, item.agent, item.id)
            })),
            truncated: truncated || unique.length > LIST_LIMIT
        }
    }

    /**
     * One at a time per terminal: each step below awaits disk and `ps`, and two running together would both pass the
     * empty-line check and type onto the same line.
     */
    connect(sessionId: string, input: AgentConversationConnectInput, hooks: { beforeWrite?: () => void; baseCommand?: string } = {}): Promise<AgentConversationConnectResult> {
        const previous = this.connecting.get(sessionId) ?? Promise.resolve()
        const run = previous.catch(() => undefined).then(() => this.connectNow(sessionId, input, hooks))
        this.connecting.set(sessionId, run)
        const done = (): void => {
            if (this.connecting.get(sessionId) === run) this.connecting.delete(sessionId)
        }
        run.then(done, done)
        return run
    }

    private async connectNow(sessionId: string, input: AgentConversationConnectInput, hooks: { beforeWrite?: () => void; baseCommand?: string }): Promise<AgentConversationConnectResult> {
        const session = this.session(sessionId)
        // a remote session's agent runs on its host (decision 0018): a conversation file here is not its own
        if (session.remote) throw new AgentConversationError(409, 'remote_session', `This session runs on ${remoteHostLabel(session.remote.host)}; its conversation is found there.`)
        if (!input || (input.agent !== 'claude' && input.agent !== 'codex') || typeof input.id !== 'string' || !UUID.test(input.id)) {
            throw new AgentConversationError(400, 'invalid_id', 'Choose an agent conversation with a valid UUID.')
        }
        if ((input.resume !== undefined && typeof input.resume !== 'boolean') || (input.force !== undefined && typeof input.force !== 'boolean')) {
            throw new AgentConversationError(400, 'invalid_request', 'resume and force must be booleans.')
        }
        this.deps.beforeConnect?.(sessionId)
        const item = await this.find(input.agent, input.id, session.cwd)
        if (!item) throw new AgentConversationError(404, 'not_found', 'The conversation file is unavailable.')
        if (await canonical(item.cwd) !== await canonical(session.cwd)) throw new AgentConversationError(409, 'cwd_mismatch', 'The conversation belongs to another working folder.')
        this.deps.beforeLink?.(input.id)
        const linkedTo = this.linkedTo(sessionId, input.agent, input.id)
        if (linkedTo) throw new AgentConversationError(409, 'linked_elsewhere', 'The conversation is linked to another terminal.', { linkedTo })
        const front = await this.deps.foreground(sessionId)
        if (front.kind === 'unknown') throw new AgentConversationError(409, 'foreground_unknown', 'Cannot verify the foreground program. Try again before connecting.')
        if (front.kind === 'claude' || (front.kind === 'codex' && (input.agent !== 'codex' || front.runningId && front.runningId.toLowerCase() !== input.id.toLowerCase()))) {
            throw new AgentConversationError(409, 'agent_running', 'Exit the running agent before linking another conversation.', { runningId: front.runningId })
        }
        if (front.kind === 'codex' && !front.runningId && !startsHere(front, item) && !input.force) {
            throw new AgentConversationError(409, 'not_started_here', 'The conversation may differ from the running Codex. Confirm Connect anyway.')
        }
        const command = hooks.baseCommand !== undefined
            ? decideAgentCommand(hooks.baseCommand, input.agent, this.deps.resolveAlias)
            : commandFor(session, input.agent, front, this.deps.resolveAlias)
        const cliCommand = command.storedCommand
        if (input.resume) {
            const latest = await this.deps.foreground(sessionId)
            // The process may have changed while the disk and process checks were in flight.
            if (front.kind !== 'shell' || latest.kind !== 'shell') throw new AgentConversationError(409, 'not_shell', 'Resume requires an idle shell.')
            // Last: the screen is read as it is once the program was looked at.
            await this.deps.beforeResume(sessionId)
        }
        // Recheck the mutable store after the final await, before persisting or typing.
        this.session(sessionId)
        // The person can type during the checks above, and nothing awaits between here and the command.
        if (input.resume) this.deps.beforeInput?.(sessionId)
        const conflict = this.linkedTo(sessionId, input.agent, input.id)
        if (conflict) throw new AgentConversationError(409, 'linked_elsewhere', 'The conversation is linked to another terminal.', { linkedTo: conflict })
        this.deps.update(sessionId, { cliSessionId: item.id, cliToolName: input.agent, cliCommand })
        this.deps.forget?.(sessionId)
        if (input.resume) {
            hooks.beforeWrite?.()
            this.deps.write(sessionId, agentResumeInput(command.inputCommand, input.agent, item.id))
        }
        return { status: 'connected', resumed: false, typed: input.resume === true, cliCommand }
    }

    private session(id: string): TerminalSession {
        const session = this.deps.sessions().find((value) => value.id === id)
        if (!session) throw new AgentConversationError(404, 'unknown_session', 'The terminal session no longer exists.')
        return session
    }

    private linkedTo(sessionId: string, agent: ConversationAgent, id: string): AgentConversationLink | null {
        const other = this.deps.sessions().find((entry) => entry.id !== sessionId && entry.cliToolName === agent && entry.cliSessionId?.toLowerCase() === id.toLowerCase())
        return other ? { sessionId: other.id, name: other.name } : null
    }

    private async codexDays(): Promise<string[]> {
        const root = join(this.deps.codexHome(), 'sessions')
        const result: string[] = []
        for (const year of (await names(root)).filter((value) => /^\d{4}$/.test(value))) {
            for (const month of (await names(join(root, year))).filter((value) => /^\d{2}$/.test(value))) {
                for (const day of (await names(join(root, year, month))).filter((value) => /^\d{2}$/.test(value))) result.push(join(root, year, month, day))
            }
        }
        return result.sort().reverse()
    }

    private async find(agent: ConversationAgent, id: string, cwd: string): Promise<Candidate | null> {
        if (agent === 'codex') {
            for (const dir of await this.codexDays()) {
                for (const name of (await names(dir)).filter((value) => matchesId(value, id))) {
                    const candidate = await readCandidate(join(dir, name), agent)
                    if (candidate?.id.toLowerCase() === id.toLowerCase()) return candidate
                }
                await yieldTurn()
            }
        } else {
            const projects = join(this.deps.claudeConfigDir(), 'projects')
            const direct = await readCandidate(join(projects, claudeProjectSlug(cwd), `${id}.jsonl`), agent)
            if (direct) return direct
            for (const dir of (await names(projects)).slice(0, HEAD_LIMIT)) {
                const candidate = await readCandidate(join(projects, dir, `${id}.jsonl`), agent)
                if (candidate) return candidate
                await yieldTurn()
            }
        }
        return null
    }
}

function startsHere(front: AgentConversationFront, item: Pick<Candidate, 'agent' | 'startedAt'>): boolean {
    return front.kind === item.agent && front.startedAt !== null && item.startedAt >= front.startedAt - 2000 && item.startedAt <= front.startedAt + 30_000
}

function dayTimestamp(dir: string): number {
    const parts = dir.split(/[\\/]/).slice(-3).map(Number)
    return new Date(parts[0], parts[1] - 1, parts[2]).getTime()
}

/** Inspect metadata before parsing bounded transcript text. Unrelated large heads stay unread. */
async function readCandidate(file: string, agent: ConversationAgent, targetCwd?: string): Promise<Candidate | null> {
    try {
        const stat = await lstat(file)
        if (!stat.isFile()) return null
        const handle = await open(file, 'r')
        let text: string
        let id = ''
        let cwd = ''
        let startedAt = NaN
        try {
            let buffer = Buffer.alloc(agent === 'codex' ? 8192 : CLAUDE_HEAD)
            let length = 0
            if (agent === 'codex') {
                length = (await handle.read(buffer, 0, 8192, 0)).bytesRead
                const meta = parseCodexRolloutHead(buffer.subarray(0, length).toString('utf8'), file)
                if (!meta || targetCwd !== undefined && await canonical(meta.cwd) !== targetCwd) return null
                ;({ id, cwd, startedAt } = meta)
                const transcript = Buffer.alloc(CODEX_HEAD)
                buffer.copy(transcript, 0, 0, length)
                buffer = transcript
            }
            const rest = await handle.read(buffer, length, buffer.length - length, length)
            const head = buffer.subarray(0, length + rest.bytesRead).toString('utf8')
            text = head.slice(0, head.lastIndexOf('\n') + 1)
        } finally { await handle.close() }
        if (agent === 'claude') {
            const records = text.split('\n').flatMap((line) => { try { return [object(JSON.parse(line))] } catch { return [] } })
            const header = records.find((record) => typeof record.cwd === 'string')
            id = basename(file, '.jsonl')
            cwd = typeof header?.cwd === 'string' ? header.cwd : ''
            startedAt = Date.parse(String(header?.timestamp))
        }
        if (!UUID.test(id) || !cwd || !Number.isFinite(startedAt)) return null
        const turns = agent === 'codex' ? parseCodexTranscript(text, 1000) : parseClaudeTranscript(text, 1000)
        const first = turns.find((turn) => turn.role === 'user' && turn.parts.some((part) => part.kind === 'text' && part.text.trim()))
        const words = first?.parts.flatMap((part) => part.kind === 'text' ? [part.text] : []).join('\n')
        if (!words?.trim()) return null
        const firstMessage = cutText(maskSecretLines(words.split(/\r?\n/)).lines.join(' ').replace(/\s+/g, ' ').trim(), 200)
        return { agent, id, cwd, startedAt, updatedAt: stat.mtimeMs, bytes: stat.size, firstMessage }
    } catch { return null }
}

/** Saved commands retain uncertain syntax; only the input field is used to start an agent. */
function commandFor(session: TerminalSession, agent: ConversationAgent, front: AgentConversationFront, resolveAlias?: AliasResolver): AgentCommandDecision {
    if (session.cliToolName === agent && session.cliCommand) return decideAgentCommand(session.cliCommand, agent, resolveAlias)
    for (const [candidate, source] of [[session.initialCommand, 'line'], [front.kind === agent ? front.argv : undefined, 'process']] as const) {
        if (!candidate) continue
        const decision = decideAgentCommand(candidate, agent, resolveAlias, source)
        if (decision.recognized) return decision
    }
    return decideAgentCommand(agent, agent, resolveAlias)
}
