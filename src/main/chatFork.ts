import type { ChatForkScope, ConversationAgent, ConversationTurn } from '../shared/conversation'
import { decideAgentCommand, inClaudeHome, lastCommandWords, type AliasResolver } from '../shared/agentCommand'
import { cutText } from '../shared/cutText'
// the chat's own reading of a reply (pure): the excerpt carries what Copy answer copies
import { turnSegments } from '../renderer/src/components/ChatView/workBlocks'
import { maskSecretLines } from './maskSecrets'

/**
 * «Fork into a new session» (Chat view): the pure part — the new session's name, its start command,
 * and the first message it gets. ConversationService.fork checks the reply and hands these to
 * ControlApiService.openFork, which opens the session.
 *
 * The first message is never part of the start command. It is typed into the agent once it is up,
 * the way the Control API types a first prompt (bracketed paste, Enter checked): a command line would
 * need shell quoting for the person's words, and a long excerpt typed before the shell's line editor
 * starts would hit the terminal's line limit.
 */

/** «Reply in thread» (Chat, phone and the Control API's fork_session alike — every fork has an answer anchor) */
export const FORK_NAME_SUFFIX = ' · thread'
/** The excerpt's turns, newest kept: the reply, and the turns before it up to this many in all. */
export const EXCERPT_MAX_TURNS = 6
/** One turn's words in the excerpt (the start is kept: an answer's point is usually up front). */
export const EXCERPT_TURN_MAX_CHARS = 4_000
/** The excerpt's turns together; the oldest are left out first. */
export const EXCERPT_MAX_CHARS = 12_000
/** «Quote this reply», at most. */
export const QUOTE_MAX_CHARS = EXCERPT_TURN_MAX_CHARS

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const AGENT_NAMES: Record<ConversationAgent, string> = { claude: 'Claude', codex: 'Codex' }
const CUT_MARK = ' … (cut)'

/** «<name> · thread», the name cut first so the mark always shows. */
export function forkSessionName(name: string, maxLength = 80): string {
    const base = name.trim() || 'Session'
    const room = Math.max(1, maxLength - FORK_NAME_SUFFIX.length)
    return (base.length > room ? cutText(base, room).trimEnd() : base) + FORK_NAME_SUFFIX
}

/**
 * The person's own start command for `agent`, as the agentCommand.ts rules keep it: an alias, its
 * options and a preparation before it survive, an old resume target (or a prompt) does not. `stored` is
 * what the new session keeps for its own restart.
 */
export function forkBaseCommand(agent: ConversationAgent, savedCommand: string | undefined, resolveAlias?: AliasResolver): { input: string; stored: string } {
    const decision = decideAgentCommand(savedCommand, agent, resolveAlias)
    return { input: decision.inputCommand, stored: decision.confident ? decision.storedCommand.trim() : decision.inputCommand }
}

/** The screen's word for the mode that asks. A transcript's default mode is read as null: no chip is shown for it. */
export const CLAUDE_DEFAULT_MODE = 'manual mode'

/**
 * Claude Code's `--permission-mode` value for a mode in the chat's words — the screen's mode row
 * (`screenAgentMode`) or the transcript's last `permissionMode` (metadata.ts) — or null when unknown.
 * 2.1.326 shows `default` as «⏸ manual mode on» (measured, fb-1117 d2b9bf31).
 */
const CLAUDE_PERMISSION_MODES: Record<string, string> = {
    bypass: 'bypassPermissions',
    auto: 'auto',
    plan: 'plan',
    'accept edits': 'acceptEdits',
    "don't ask": 'dontAsk',
    [CLAUDE_DEFAULT_MODE]: 'default'
}
export function claudePermissionMode(words: string | null | undefined): string | null {
    return (words && CLAUDE_PERMISSION_MODES[words.trim().toLowerCase()]) || null
}

const SKIP_PERMISSIONS = '--dangerously-skip-permissions'
const PERMISSION_MODE = '--permission-mode'
const BYPASS_MODE = 'bypassPermissions'
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
/** Quoted, a name is the program itself: zsh and bash look only a bare word up as an alias. */
const CLAUDE_ITSELF = "'claude'"

const programAt = (words: { text: string }[]): number => words.findIndex((word) => !ASSIGNMENT.test(word.text))
const asWritten = (words: { raw: string }[]): string => words.map((word) => word.raw).join(' ')

/** The command's words without the flags that pick a start mode; null when there were none to take out. */
function withoutModeFlags(words: { text: string; raw: string }[]): { text: string; raw: string }[] | null {
    const kept: { text: string; raw: string }[] = []
    let dropped = false
    for (let i = 0; i < words.length; i++) {
        const text = words[i].text
        if (text === SKIP_PERMISSIONS || text.startsWith(`${PERMISSION_MODE}=`)) {
            dropped = true
            continue
        }
        if (text === PERMISSION_MODE) {
            dropped = true
            i++ // its value
            continue
        }
        kept.push(words[i])
    }
    return dropped ? kept : null
}

/**
 * `command` with the alias it runs written out where the shell would put it: a `NAME=value` before it and what the
 * alias runs first stay in front. A name in its own alias is the program, and is quoted: typed bare, the shell would put
 * the alias there again. `namedMode`: the alias picked a start mode, taken out here; from an alias named `claude` on, only
 * the flag that skips the questions counts, as a mode typed after the alias wins over the alias's own. Null: no alias is left.
 */
function writeOutAlias(command: string, seen: Set<string>, resolveAlias?: AliasResolver): { command: string; namedMode: boolean } | null {
    const last = lastCommandWords(command)
    const at = last ? programAt(last.words) : -1
    if (!last || at < 0) return null
    const { text: name, raw } = last.words[at]
    if (seen.has(name) || (name === 'claude' && raw !== name)) return null
    seen.add(name)
    const expansion = resolveAlias?.(name)
    if (!expansion) return null
    const inner = lastCommandWords(expansion)
    const inClaudeAlias = seen.has('claude')
    // the flag where it cannot be taken out: in words that do not read, or before the last command
    if (inClaudeAlias && expansion.includes(SKIP_PERMISSIONS) && !inner?.words.some((word) => word.text === SKIP_PERMISSIONS)) return { command: CLAUDE_ITSELF, namedMode: true }
    if (inClaudeAlias && expansion.slice(0, inner?.start).includes(SKIP_PERMISSIONS)) return { command: CLAUDE_ITSELF, namedMode: true }
    if (!inner) return null
    const kept = withoutModeFlags(inner.words)
    const words = kept ?? inner.words
    const program = programAt(words)
    const written = words.map((word, i) => (i === program && seen.has(word.text) ? { raw: `'${word.text}'` } : word))
    const before = command.slice(0, last.start) + last.words.slice(0, at).map((word) => `${word.raw} `).join('')
    return {
        command: before + expansion.slice(0, inner.start) + asWritten([...written, ...last.words.slice(at + 1)]),
        namedMode: inClaudeAlias ? inner.words.some((word) => word.text === SKIP_PERMISSIONS) : kept !== null
    }
}

/**
 * `command` started in permission mode `mode` (a `--permission-mode` value) instead of the one it names
 * (fb-1117 d2b9bf31): a fork kept the parent's start command, so a parent opened with
 * `--permission-mode default` and switched to auto with Shift+Tab forked a child that asked for every tool.
 * Measured on 2.1.326: the last `--permission-mode` wins, but `--dangerously-skip-permissions` beats any of
 * them — so both are taken out of the agent's own words, and out of an alias that hides them (or runs one
 * that does), which is then typed expanded as far as the last that names a mode, before `--permission-mode
 * <mode>` is added. A command it cannot read gets the flag added as it is. `mode` null: the command as it was.
 * An alias named `claude` that skips the questions counts too. When what it leaves could not be read again at a restart,
 * which would then type `claude` and get the alias back, the program alone is typed.
 * A thread that skips the questions has no flag to lose: every alias stays as the person wrote it.
 */
export function withPermissionMode(command: string, mode: string | null, resolveAlias?: AliasResolver): string {
    if (!mode) return command
    const last = lastCommandWords(command)
    if (!last) return `${command} ${PERMISSION_MODE} ${mode}`
    let typed = command.slice(0, last.start) + asWritten(withoutModeFlags(last.words) ?? last.words)
    const aliasOf: AliasResolver = (name) => (mode === BYPASS_MODE ? undefined : resolveAlias?.(name))
    const seen = new Set<string>()
    let withoutClaudeAlias = false
    for (let next = writeOutAlias(typed, seen, aliasOf); next; next = writeOutAlias(next.command, seen, aliasOf)) {
        if (!next.namedMode && !withoutClaudeAlias) continue
        typed = next.command
        withoutClaudeAlias = seen.has('claude')
    }
    if (withoutClaudeAlias) {
        const { confident, stripped } = decideAgentCommand(typed, 'claude', resolveAlias)
        if (!confident || stripped) typed = CLAUDE_ITSELF
    }
    return `${typed} ${PERMISSION_MODE} ${mode}`
}

/**
 * Whole: the agent's own fork of conversation `id` — Claude `--resume <id> --fork-session`, Codex `fork <id>`.
 * `claudeMode`: the parent's mode now (a `--permission-mode` value), which the child starts in. `claudeHome`: the
 * configuration folder the parent's conversation is kept in, when that is not the app's own.
 */
export function forkCommand(agent: ConversationAgent, savedCommand: string | undefined, id: string, resolveAlias?: AliasResolver, claudeMode: string | null = null, claudeHome?: string): string {
    if (!UUID.test(id)) throw new Error('The conversation id is not a UUID.')
    const base = forkBaseCommand(agent, savedCommand, resolveAlias).input
    return agent === 'codex' ? `${base} fork ${id}` : inClaudeHome(`${withPermissionMode(base, claudeMode, resolveAlias)} --resume ${id} --fork-session`, claudeHome, resolveAlias)
}

/** A turn as words: the person's text (a picture as «[image]»), or the agent's final answer — not its work. */
export function turnWords(turn: ConversationTurn): string {
    if (turn.role === 'user') {
        return turn.parts
            .flatMap((part) => (part.kind === 'text' ? [part.text] : part.kind === 'image' ? ['[image]'] : []))
            .join('\n')
            .trim()
    }
    return turnSegments(turn.parts)
        .filter((segment) => segment.kind === 'answer')
        .flatMap((segment) => segment.parts.map((part) => part.text))
        .join('\n\n')
        .trim()
}

function cut(text: string, max: number): string {
    return text.length > max ? cutText(text, max - CUT_MARK.length).trimEnd() + CUT_MARK : text
}

/** Secrets in what the turns hold are masked; a line count stays as it was. */
function mask(text: string): string {
    return maskSecretLines(text.split('\n'), { joinLines: false }).lines.join('\n')
}

export interface ForkMessageInput {
    /** every turn of the conversation, oldest first (TranscriptRead.turns) */
    turns: ConversationTurn[]
    /** the reply forked from */
    turnIndex: number
    agent: ConversationAgent
    /** the session forked from, named in the excerpt's head line */
    sourceName: string
    scope: ChatForkScope
    message: string
    quote: boolean
}

/** The excerpt's turns: the reply and those before it, newest kept, within the turn and character caps. */
function excerptBlocks(turns: ConversationTurn[], turnIndex: number, agent: ConversationAgent): string[] {
    const blocks: string[] = []
    let used = 0
    for (let index = turnIndex; index >= 0 && blocks.length < EXCERPT_MAX_TURNS; index--) {
        const turn = turns[index]
        const words = turnWords(turn)
        if (!words) continue
        const block = `### ${turn.role === 'user' ? 'Me' : AGENT_NAMES[agent]}\n${cut(words, EXCERPT_TURN_MAX_CHARS)}`
        // the reply itself always goes in; an older turn only while there is room
        if (blocks.length > 0 && used + block.length > EXCERPT_MAX_CHARS) break
        blocks.unshift(block)
        used += block.length
    }
    return blocks
}

/** What the new session's agent is sent first; '' when there is nothing to send (a bare whole fork). */
export function forkFirstMessage(input: ForkMessageInput): string {
    const words = input.message.trim()
    if (input.scope === 'excerpt') {
        const blocks = excerptBlocks(input.turns, input.turnIndex, input.agent)
        const head =
            `[Context copied from the session "${input.sourceName}": its last ${blocks.length} ${blocks.length === 1 ? 'turn' : 'turns'} ` +
            'up to the reply I branched from. An excerpt of the conversation, not a summary.]'
        const tail = words || 'That is the context. Wait for my next message.'
        return `${head}\n\n${mask(blocks.join('\n\n'))}\n\n---\n\n${tail}`
    }
    if (!input.quote) return words
    const reply = input.turns[input.turnIndex]
    const quoted = reply ? mask(cut(turnWords(reply), QUOTE_MAX_CHARS)) : ''
    if (!quoted) return words
    const block = quoted.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')
    return words ? `About this reply of yours:\n\n${block}\n\n${words}` : `About this reply of yours:\n\n${block}`
}
