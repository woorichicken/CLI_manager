// From ovis (https://github.com/devswha/ovis, 3e51902) — MIT, Copyright (c) 2026 devswha. Modified.
// Sources: src/lib/filePaths.ts (splitFilePaths adapted for uploads · codeIsFilePath · fileLineTarget), src/lib/diff.ts
// (lineDiff, verbatim), src/lib/userMessageFold.ts (verbatim), src/lib/modelName.ts (modelLabel, verbatim),
// src/lib/todos.ts (todoSnapshot · todoCallSummary for Claude TodoWrite and Codex update_plan only — the
// omp/omo/gjc operation lists are left out). Gathered in one file; the chat's own helpers follow at the end.
import type { ChatCommand, ChatOpenMode, ConversationPart, ConversationSnapshot, ConversationTurn, ToolPart } from '../../../../shared/conversation'
import { BROWSER_PAGE_EXTENSIONS, SYSTEM_TYPES } from '../../../../shared/fileKinds'
import { SKILL_CHARS_MAX, SKILL_LINES_MAX, splitReply, withQuotes, withSkillQuotes, type Quotes, type ReplyTo } from '../../../../shared/replyTo'
import { SESSION_LINK_REGEX } from '../../utils/sessionLink'
import { ANSWER_LINK } from './threadTurns'

// ---------------------------------------------------------------- file paths (src/lib/filePaths.ts)

/** The terminal's matcher takes the same line, column and range suffixes. */
const LINE_SUFFIX = /(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/
/** what a name is made of: any script's letters, digits and marks */
const NAME = '\\p{L}\\p{N}\\p{M}_'
const ROOT = '(?:~\\/|\\.{1,2}\\/|\\/)'
const EXTENSION = '\\.[A-Za-z0-9]{1,8}'
const LINE = '(?::\\d+(?::\\d+)?|#L\\d+(?:-L?\\d+)?)?'
const SEGMENT = `[${NAME}@.+-]+`
const FILE_NAME = `[${NAME}@+-][${NAME}@.+-]*${EXTENSION}`
const BARE_PATH = new RegExp(`(?<![${NAME}/.@~-])(?<!\\+(?!~))(${ROOT}?(?:${SEGMENT}\\/)+${FILE_NAME}${LINE})(?![\\w/])`, 'gu')
const SPACED = `${SEGMENT}(?: ${SEGMENT})*`
const SPACED_NAME = `[${NAME}@+-](?:[${NAME}@.+-]| (?=[${NAME}@.+-]))*${EXTENSION}`
const CODE_PATH = new RegExp(`^(?:${ROOT}(?:${SPACED}\\/)*${SPACED_NAME}|${SEGMENT}\\/(?:${SPACED}\\/)*${SPACED_NAME}|${FILE_NAME})${LINE}$`, 'u')
const CODE_NAME =
    /^(?:process\.(?:env|argv|cwd|exit|platform|stdout|stderr|stdin)(?:\.\w+)?|Math\.(?:random|floor|ceil|round|max|min|abs|pow|sqrt|trunc|sign)|JSON\.(?:parse|stringify)|console\.(?:log|error|warn|info|debug)|Object\.(?:keys|values|entries|assign|freeze)|Array\.(?:from|isArray)|Promise\.(?:all|race|any|allSettled|resolve|reject)|Number\.(?:isFinite|isInteger|parseInt|parseFloat)|tool\.(?:monitor|read|bash|grep|write|edit)|os\.(?:path|environ|getcwd|getenv)|sys\.(?:argv|path|exit|stdout|stderr)|window\.(?:location|history|open)|document\.(?:body|title|cookie))$/
export function isCodeName(name: string): boolean {
    return !name.includes('/') && CODE_NAME.test(name)
}
const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}'
const SCRIPT_SEAM = new RegExp(`(?<=[${CJK}])(?=[A-Za-z])|(?<=[A-Za-z])(?=[${CJK}])`, 'u')

function* pathMatches(text: string): Generator<{ index: number; 0: string; 1: string }> {
    let start = 0
    for (const run of text.split(SCRIPT_SEAM)) {
        for (const match of run.matchAll(BARE_PATH)) yield { index: start + (match.index ?? 0), 0: match[0], 1: match[1]! }
        start += run.length
    }
}

const UPLOAD_PICTURE = /^(?:~|(?:\/[^/\s]+)+)\/\.climanager\/chat-attachments\/\d{4}-\d{2}-\d{2}\/\d{13}-[a-f0-9]{8}\.(?:png|jpe?g|gif|webp|bmp)$/

/** The path a remote Chat upload receives on the host. */
export function isUploadedPicture(path: string): boolean {
    return !/\/\.{1,2}\//.test(path) && UPLOAD_PICTURE.test(path)
}

/** Text split into plain runs and the file paths in it. */
export function splitFilePaths(text: string): (string | { path: string })[] {
    const parts: (string | { path: string })[] = []
    let offset = 0
    for (const match of pathMatches(text)) {
        const index = match.index
        if (!/\p{L}/u.test(match[1]!.replace(LINE_SUFFIX, '').replace(/\.[A-Za-z0-9]{1,8}$/, ''))) continue
        const target = match[1]
        // An upload's @ is message text. Keep @ in project aliases and scoped packages.
        const upload = target.startsWith('@/') && isUploadedPicture(target.slice(1))
        const start = upload ? index + 1 : index
        if (start > offset) parts.push(text.slice(offset, start))
        parts.push({ path: upload ? target.slice(1) : target })
        offset = index + match[0].length
    }
    if (offset < text.length) parts.push(text.slice(offset))
    return parts
}

/** A code span that is a single file name or path (`README.md`, `src/app.ts`). */
export function codeIsFilePath(code: string): boolean {
    const name = code.replace(LINE_SUFFIX, '')
    return (
        CODE_PATH.test(code) &&
        !isCodeName(name) &&
        /\p{L}/u.test(name.replace(/\.[A-Za-z0-9]{1,8}$/, '')) &&
        !/^\d+(?:\.\d+)+$/.test(name) &&
        code.split(' ').filter((word) => CODE_PATH.test(word)).length < 2
    )
}

/** Split a viewer target; columns and range ends are ignored, and only positive safe lines are marked. */
/** What a click on a file the chat names asked for: ⌘ (Ctrl off the Mac) opens it outside the app, ⌥ (Alt) beside the session. */
export function chatOpenMode(event: { metaKey: boolean; ctrlKey: boolean; altKey: boolean }, mac: boolean): ChatOpenMode {
    if (mac ? event.metaKey : event.ctrlKey) return 'outside'
    if (event.altKey) return 'beside'
    return 'preview'
}

/** A file link's tooltip: the path, then what a modified click does with that kind of file. */
export function chatOpenTitle(target: string, mac: boolean): string {
    const extension = fileLineTarget(target).path.split('/').pop()?.split('.').pop()?.toLowerCase() ?? ''
    const [primary, alt] = mac ? ['⌘', '⌥'] : ['Ctrl+', 'Alt+']
    if (BROWSER_PAGE_EXTENSIONS.has(extension)) return `Open ${target} — ${primary}click: browser · ${alt}click: side by side`
    if (SYSTEM_TYPES.has(extension)) return `Open ${target}`
    return `Open ${target} — ${primary}click: default app`
}

export function fileLineTarget(target: string): { path: string; line: number | null } {
    const suffix = LINE_SUFFIX.exec(target)
    if (suffix === null) return { path: target, line: null }
    const line = Number(suffix[1] ?? suffix[2])
    return { path: target.slice(0, suffix.index), line: Number.isSafeInteger(line) && line >= 1 ? line : null }
}

/** The file a tool call read or wrote, when it names one. */
export function toolFile(tool: ToolPart, input: Record<string, unknown>): string | null {
    const path = input.file_path ?? input.notebook_path ?? (tool.name === 'view_image' ? input.path : undefined)
    return typeof path === 'string' && path.trim() ? path : null
}

/** Text past this many characters links no paths (a whole tool output); nor does one with more paths than FILE_LINK_COUNT. */
export const FILE_LINK_LIMIT = 256 * 1024
export const FILE_LINK_COUNT = 500

// ---------------------------------------------------------------- line diff (src/lib/diff.ts)

export interface DiffLine {
    kind: 'same' | 'del' | 'add'
    text: string
}
const MAX_CELLS = 250_000
export function lineDiff(before: string, after: string): DiffLine[] {
    const a = before === '' ? [] : before.split('\n')
    const b = after === '' ? [] : after.split('\n')
    if (a.length * b.length > MAX_CELLS) return [...a.map((text) => ({ kind: 'del' as const, text })), ...b.map((text) => ({ kind: 'add' as const, text }))]
    const width = b.length + 1
    const lcs = new Uint32Array((a.length + 1) * width)
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            lcs[i * width + j] = a[i] === b[j] ? lcs[(i + 1) * width + j + 1]! + 1 : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!)
        }
    }
    const lines: DiffLine[] = []
    let i = 0
    let j = 0
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            lines.push({ kind: 'same', text: a[i]! })
            i++
            j++
        } else if (lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!) lines.push({ kind: 'del', text: a[i++]! })
        else lines.push({ kind: 'add', text: b[j++]! })
    }
    while (i < a.length) lines.push({ kind: 'del', text: a[i++]! })
    while (j < b.length) lines.push({ kind: 'add', text: b[j++]! })
    return lines
}

// ---------------------------------------------------------------- long user messages (src/lib/userMessageFold.ts)

export const USER_MESSAGE_FOLD_LINES = 6
export const USER_MESSAGE_FOLD_CHARS = 900
const MARKDOWN_LINK = /!?\[([^\]\n]*)\]\((?:<[^>\n]*>|[^\s)]*)\)/g
export function visibleUserMessageText(text: string): string {
    return text.replace(MARKDOWN_LINK, '$1')
}
export function shouldFoldUserMessage(text: string): boolean {
    const visible = visibleUserMessageText(text).trim()
    if (visible.length === 0) return false
    return visible.length > USER_MESSAGE_FOLD_CHARS || visible.split('\n').length > USER_MESSAGE_FOLD_LINES
}

/** What a folded message still shows: its first lines, as Claude Code's `… +N lines` (bcbbbec5). */
const USER_MESSAGE_SHOWN_LINES = 4
const USER_MESSAGE_SHOWN_CHARS = 400

/** A long message's head and how many lines stay behind the fold; null when it does not fold. */
export function foldUserMessage(text: string): { head: string; hiddenLines: number } | null {
    if (!shouldFoldUserMessage(text)) return null
    const lines = text.trim().split('\n')
    let head = lines.slice(0, USER_MESSAGE_SHOWN_LINES).join('\n')
    if (head.length > USER_MESSAGE_SHOWN_CHARS) {
        // one long paragraph: cut at a word, so a path or a link is not left half
        const cut = head.lastIndexOf(' ', USER_MESSAGE_SHOWN_CHARS)
        head = head.slice(0, cut > 0 ? cut : USER_MESSAGE_SHOWN_CHARS)
    }
    return { head, hiddenLines: lines.length - head.split('\n').length }
}

// ---------------------------------------------------------------- model names (src/lib/modelName.ts)

export interface ModelLabel {
    text: string
    /** false: `text` is the id as received */
    named: boolean
}
const NUMBER = '[1-9]\\d?'
const CLAUDE = new RegExp(`^(?:anthropic/)?claude-(opus|sonnet|haiku|fable|mythos)-(${NUMBER})(?:-(0|${NUMBER}))?$`, 'u')
const GPT = new RegExp(`^gpt-(${NUMBER}(?:\\.${NUMBER})?)(-sol)?$`, 'u')
const GLM = new RegExp(`^glm-(${NUMBER}(?:\\.${NUMBER})?)$`, 'u')
export function modelLabel(id: string): ModelLabel {
    const claude = CLAUDE.exec(id)
    if (claude) {
        const family = claude[1]!
        return { text: `${family.charAt(0).toUpperCase()}${family.slice(1)} ${claude[2]}${claude[3] === undefined ? '' : `.${claude[3]}`}`, named: true }
    }
    const gpt = GPT.exec(id)
    if (gpt) return { text: `GPT-${gpt[1]}${gpt[2] === undefined ? '' : '-Sol'}`, named: true }
    const glm = GLM.exec(id)
    if (glm) return { text: `GLM-${glm[1]}`, named: true }
    return { text: id, named: false }
}

// ---------------------------------------------------------------- todo lists (src/lib/todos.ts)

export type TodoStatus = 'pending' | 'in_progress' | 'completed'
export interface TodoItem {
    label: string
    status: TodoStatus
    /** what the agent says it is doing (Claude's `activeForm`) */
    active?: string
}

const record = (value: unknown): Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)

/** Claude Code `TodoWrite` and Codex `update_plan` send the whole list every time. */
export function isTodoTool(name: string): boolean {
    return name === 'TodoWrite' || name === 'update_plan'
}

/** The whole list one todo call leaves, or null when it cannot be read. */
export function todoSnapshot(part: ToolPart): TodoItem[] | null {
    if (!isTodoTool(part.name)) return null
    let input: unknown
    try {
        input = JSON.parse(part.input)
    } catch {
        return null
    }
    const whole = part.name === 'TodoWrite'
    const list = record(input)[whole ? 'todos' : 'plan']
    if (!Array.isArray(list)) return null
    const items: TodoItem[] = []
    for (const entry of list) {
        const fields = record(entry)
        const label = text(fields[whole ? 'content' : 'step'])
        if (label === null) return null
        const status = fields['status']
        const active = text(fields['activeForm'])
        items.push({
            label,
            status: status === 'completed' ? 'completed' : status === 'in_progress' ? 'in_progress' : 'pending',
            ...(active ? { active } : {})
        })
    }
    return items
}

// ---------------------------------------------------------------- the chat's own helpers

/** `3/7 done` for a list. */
export function todoProgress(items: TodoItem[]): { done: number; total: number; current: TodoItem | null } {
    return {
        done: items.filter((item) => item.status === 'completed').length,
        total: items.length,
        current: items.find((item) => item.status === 'in_progress') ?? null
    }
}

/** The list the newest todo call in these turns left. */
export function latestTodos(turns: { parts: ConversationPart[] }[]): TodoItem[] | null {
    for (let t = turns.length - 1; t >= 0; t--) {
        const parts = turns[t].parts
        for (let p = parts.length - 1; p >= 0; p--) {
            const part = parts[p]
            if (part.kind !== 'tool' || !isTodoTool(part.name)) continue
            const items = todoSnapshot(part)
            if (items) return items
        }
    }
    return null
}

/** Pages the agent published with Claude's Artifact tool, newest first: their claude.ai address and a title. */
export function artifactLinks(turns: { parts: ConversationPart[] }[]): { url: string; title: string }[] {
    const found = new Map<string, string>()
    for (let t = turns.length - 1; t >= 0; t--) {
        for (const part of turns[t].parts) {
            if (part.kind !== 'tool' || part.name !== 'Artifact' || part.error) continue
            const url = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[\w-]+/.exec(part.output)?.[0]
            if (!url || found.has(url)) continue
            let title = ''
            try {
                const input = record(JSON.parse(part.input))
                title = text(input.title) ?? text(input.file_path)?.split('/').pop() ?? ''
            } catch {
                title = ''
            }
            found.set(url, title || url)
        }
    }
    return [...found].map(([url, title]) => ({ url, title }))
}

/**
 * An answer to paste to another agent (fb-1123 45127b82 «메타데이터 복사»): which session and which answer it is,
 * then the answer — like the checklist's and the Related dialog's «Copy for agent». The session link carries the
 * id's first 8 characters (a full id breaks across Claude Code's wrapped rows — sessionLink.ts). `answerNumber`
 * of `answerTotal` counts the agent's answers in the whole conversation; left out when not all of it is read
 * (a long file, «Show earlier» not opened) — then the time alone says which. The time carries its UTC offset.
 */
export function answerForAgent(input: AnswerMetaInput & { answer: string }): string {
    return [answerMeta(input), '', input.answer.trim()].join('\n')
}

/** Which answer: the session, its place among the answers, its time (`answerForAgent`'s head). */
export interface AnswerMetaInput {
    sessionName?: string
    sessionId: string
    at: string | null
    answerNumber?: number
    answerTotal?: number
}

/**
 * The answer's metadata alone (fb-1205b 952d50ec, people's decision 12-04: «메타데이터만 복사»): the session's name
 * and link, «Answer n of m», its time — no body. Another agent reads the answer itself through the link.
 */
export function answerMeta(input: AnswerMetaInput): string {
    const name = input.sessionName ? `"${input.sessionName}"` : 'a session'
    const date = input.at ? new Date(input.at) : null
    const pad = (n: number): string => String(n).padStart(2, '0')
    let when: string | null = null
    if (date && !Number.isNaN(date.getTime())) {
        const offset = -date.getTimezoneOffset()
        const zone = `UTC${offset >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
        when = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())} (${zone})`
    }
    const place = input.answerNumber && input.answerTotal ? `Answer ${input.answerNumber} of ${input.answerTotal}` : null
    const about = [place, when ? `answered ${when}` : null].filter(Boolean).join(' · ')
    return [`From ${name} in CLI Manager · climanager://session/${input.sessionId.slice(0, 8)}`, ...(about ? [about] : [])].join('\n')
}

/** «2:14 PM» today, «11/9 2:14 PM» another day. */
export function clockTime(ts: string): string {
    const date = new Date(ts)
    if (Number.isNaN(date.getTime())) return ''
    const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { month: 'numeric', day: 'numeric' })} ${time}`
}

/**
 * Where a reply's quote goes around `words`, or null when it cannot go with them: a `!` line is run by the shell and a
 * built-in command takes the quote as its argument. A skill has to open the message; anything else comes after the quote.
 */
export function replyPlace(words: string, commands: readonly ChatCommand[]): 'before' | 'after' | null {
    if (/^\s*!/.test(words)) return null
    const name = /^\s*\/(\S+)/.exec(words)?.[1]
    const command = name === undefined ? undefined : commands.find((item) => (item.trigger ?? '/') === '/' && item.name === name)
    if (!command) return 'before'
    return command.source === 'builtin' ? null : 'after'
}

/** `words` with what they quote as they go to the agent, or why they do not go with it. `commandNotice`: the list is not whole yet; an empty one: this agent's are not known here (OpenCode). */
export function replyMessage(
    quotes: Quotes,
    words: string,
    { commands, commandNotice, shortSkills, agentName }: { commands: readonly ChatCommand[] | null; commandNotice: string | null; shortSkills: boolean; agentName: string }
): { text: string } | { refused: string } {
    if (commands === null && mayNameCommand(words)) return { refused: `Reading ${agentName}'s commands… send it again.` }
    const name = /^\s*(\S+)/.exec(words)?.[1] ?? ''
    const place = replyPlace(words, commands ?? [])
    if (place === null) return { refused: `${name} runs without a quote — take the quote off (✕) to send it.` }
    if (place === 'before' && /^\/[\w:.-]+$/.test(name)) {
        if (commandNotice) return { refused: `${commandNotice} Send it again, or take the quote off (✕).` }
        if (commands?.length === 0) return { refused: `${name} may be a command of ${agentName}'s — take the quote off (✕) to send it.` }
    }
    if (place === 'before' || !shortSkills) return { text: withQuotes(quotes, words, place) }
    const text = withSkillQuotes(quotes, words)
    return text === null
        ? { refused: `${name} runs only from ${SKILL_LINES_MAX} lines and ${SKILL_CHARS_MAX} characters, its quote among them — shorten it or take the quote off (✕).` }
        : { text }
}

const lettersOf = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, '')
const secondOf = (ts: string | null | undefined): number => (ts ? Math.floor(Date.parse(ts) / 1000) : NaN)

export function replyTurnIndex(turns: readonly ConversationTurn[], reply: ReplyTo, whole: boolean): number {
    if (reply.at === null && !whole) return -1
    const quote = reply.quote.replace(/…$/, '').trim()
    const linesOf = (text: string) => text.split('\n').map(lettersOf).filter(Boolean)
    const at = secondOf(reply.at)
    const mine = reply.target === 'user'
    const candidates = turns.flatMap((turn, index) => {
        if (mine ? turn.role !== 'user' || turn.via : turn.role !== 'assistant') return []
        const start = secondOf(mine ? turn.ts : turn.ts ?? turn.end_ts)
        const end = mine ? start : secondOf(turn.end_ts ?? turn.ts)
        if (reply.at !== null && !(start <= at && at <= end)) return []
        return mine && !copyableUserWords(turn).trim() ? [] : [index]
    })
    if (mine && reply.at !== null && candidates.length === 1) return candidates[0]
    const matching = (lines: string[]) => candidates.filter((index) => {
        const turn = turns[index]
        if (mine) {
            const written = copyableUserWords(turn).replace(/\s+/g, ' ')
            const excerpt = (quote || reply.quote.trim()).replace(/\s+/g, ' ')
            return excerpt.length > 0 && written.includes(excerpt)
        }
        const source = turn.parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join('\n')
        const hasWords = (written: string): boolean => {
            const letters = lettersOf(written)
            return lines.length > 0 && lines.every((line) => letters.includes(line))
        }
        return hasWords(source) || hasWords(source.replace(ANSWER_LINK, '$1'))
    })
    let matches = matching(linesOf(quote))
    if (!mine && quote.includes('\ue200genui\ue202')) {
        const withoutMarkers = matching(linesOf(quote.replace(/\ue200genui\ue202[^\ue201]*(?:\ue201|$)/g, '')))
        matches = [...new Set([...matches, ...withoutMarkers.filter((index) => turns[index].codexOriginalWords)])]
    }
    return matches.length === 1 ? matches[0] : -1
}

/** `12s`, `3m 05s`, `1h 02m` — how long a turn has been working. */
export function formatElapsed(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000))
    if (seconds < 60) return `${seconds}s`
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
    return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

/** `84k`, `1.2M` tokens. */
export function formatTokens(count: number): string {
    if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 0 : 1)}M`
    if (count >= 1000) return `${Math.round(count / 1000)}k`
    return String(count)
}

/** An absolute path for one the chat names: `~/` and relative paths resolve against home and the session's folder. */
export function resolveChatPath(path: string, cwd: string | undefined, home?: string): string {
    if (path.startsWith('/')) return path
    if (path.startsWith('~/') && home) return `${home.replace(/\/$/, '')}/${path.slice(2)}`
    if (!cwd) return path
    const parts = `${cwd.replace(/\/$/, '')}/${path}`.split('/')
    const out: string[] = []
    for (const part of parts) {
        if (part === '..') out.pop()
        else if (part !== '.' && part !== '') out.push(part)
    }
    return `/${out.join('/')}`
}

/** The person's message as typed: a `/command` or `! shell` never comes back as a user bubble. */
export function isCommandText(text: string): boolean {
    return /^\s*[/!]/.test(text)
}

/** Claude Code's marker of a turn the person stopped. */
export const INTERRUPTED_TEXT = /^\[Request interrupted by user(?: for tool use)?\]$/

/** The person's words in a user turn: its text parts, without the «stopped» marker. */
export function userTurnWords(turn: ConversationTurn): string {
    return userTextParts(turn).join('\n\n')
}

export function copyableUserWords(turn: ConversationTurn): string {
    return userTextParts(turn).map((text) => splitReply(text).words).join('\n\n')
}

function userTextParts(turn: ConversationTurn): string[] {
    return turn.parts.flatMap((part) => (part.kind === 'text' && !INTERRUPTED_TEXT.test(part.text.trim()) ? [part.text] : []))
}

const sameWords = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim()

/**
 * Stop before Claude answered puts the prompt back in its input box, and Chat's Stop takes it into the message box
 * (682ea4de). That prompt is not a sent message any more (f49af50a): which turns to fold — the conversation's last
 * prompt, when its words are `returned` and no answer came after it, and any «[Request interrupted by user]» marker
 * written after it (Claude Code 2.1.3xx wrote none on the reported screen; older records and chat-mock do). Null
 * when the tail is anything else: an answer, other words, nothing returned. `ts`: the stopped turn's time when it was
 * known — a later prompt with the same words (sent again from the terminal, the inbox) is that new turn, not folded.
 */
/**
 * The words Stop brought back, bound to the turn they were. `ts` null: the record had not shown that turn yet when Stop
 * moved the words; `after` is then the newest person's turn seen at that moment (null: none), so the next one decides.
 */
export interface ReturnedDraft {
    text: string
    ts: string | null
    after?: string | null
}

/**
 * Settles a latch Stop made before the record had the stopped turn (review r2 #8): the first person's turn after `after`
 * binds it when it has the words, and ends it when it has other words — sent from anywhere (terminal, inbox, phone). A
 * bound latch, or one with nothing new yet, comes back as it is (same object).
 */
export function settleReturnedDraft(turns: ConversationTurn[], latch: ReturnedDraft): ReturnedDraft | null {
    if (latch.ts !== null) return latch
    const people = turns.filter((turn) => turn.role === 'user' && userTurnWords(turn).trim())
    const start = latch.after ? people.findIndex((turn) => turn.ts === latch.after) + 1 : 0
    const next = people[start]
    if (!next) return latch
    return sameWords(userTurnWords(next), latch.text) && next.ts ? { text: latch.text, ts: next.ts } : null
}

/** The newest person's turn (its time), for a latch made before the record caught up. */
export function lastPersonTurnTs(turns: ConversationTurn[]): string | null {
    for (let at = turns.length - 1; at >= 0; at--) if (turns[at].role === 'user' && userTurnWords(turns[at]).trim()) return turns[at].ts
    return null
}

/** A turn that only says Claude Code was stopped («[Request interrupted by user]»). */
function onlyInterruptMarker(turn: ConversationTurn): boolean {
    return turn.role === 'user' && turn.parts.length > 0 && turn.parts.every((part) => part.kind === 'text' && INTERRUPTED_TEXT.test(part.text.trim()))
}

/**
 * The person's prompts Stop ended before any answer came (f49af50a r2, people's decision 11-29: «아예 숨겨야할듯 기존
 * 안쓰는 말은»), read from the record so they stay hidden after the words are sent again, on the phone, after a remount:
 * a person's prompt whose next turn — past «stopped» markers — is another person's prompt, with nothing of the agent's
 * between. Its markers go with it. A `/command` (answered in the terminal, no model turn) and a message the Control
 * API typed are not the person's prompts. A message Claude took in while it worked was read, not stopped, and so was
 * the prompt it came directly after: that one's turn was running (T1499). A prompt directly before one that came out of
 * Claude's queue is shown too (T1515), also when Stop ended it with that one waiting: the record cannot tell. The last
 * prompt is not here — still unanswered may mean still working; Stop's latch (`returnedPromptTurns`) covers it while its
 * words sit in the message box.
 */
export function stoppedPromptTurns(turns: ConversationTurn[]): Set<number> {
    const hidden = new Set<number>()
    for (let at = 0; at < turns.length; at++) {
        const turn = turns[at]
        if (turn.role !== 'user' || turn.via || turn.queued) continue
        const words = userTurnWords(turn).trim()
        if (!words || isCommandText(words)) continue
        let next = at + 1
        while (next < turns.length && onlyInterruptMarker(turns[next])) next++
        const after = turns[next]
        if (!after || after.role !== 'user' || !userTurnWords(after).trim()) continue
        if ((after.queued || after.dequeued) && next === at + 1) continue
        for (let marker = at; marker < next; marker++) hidden.add(marker)
    }
    return hidden
}

/**
 * How many of a thread's turns its panel shows (fb-1205b 609a81ef) — the count on the chip under the parent's reply.
 * The panel leaves out the prompts Stop ended before an answer (`stoppedPromptTurns`) and, while its words sit back in
 * the message box, the last one (`returnedPromptTurns`, the Chat's own latch). Main has no latch: it leaves the last
 * prompt out when the record says it was stopped — «stopped» markers after it and nothing else. A stop without a marker
 * (newer Claude Code writes none) cannot be told from a prompt still working, so that one still counts. Claude only, as
 * the panel.
 */
export function shownThreadTurnCount(turns: ConversationTurn[], claude: boolean): number {
    if (!claude) return turns.length
    const hidden = stoppedPromptTurns(turns)
    let at = turns.length - 1
    while (at >= 0 && onlyInterruptMarker(turns[at])) at--
    const last = turns[at]
    if (at < turns.length - 1 && last && last.role === 'user' && !last.via && !last.queued) {
        const words = userTurnWords(last).trim()
        if (words && !isCommandText(words)) for (let index = at; index < turns.length; index++) hidden.add(index)
    }
    return turns.length - hidden.size
}

/**
 * What the agent said back to a message the Control API typed (efa3932b r2, people's decision 11-29: «흐리게 보이고 +
 * 대답까지»): every turn after such a message up to the next prompt that is not one — answers, notices, task results.
 * A message another session sent and its answer go dim together, or hide together.
 */
export function apiReplyTurns(turns: ConversationTurn[]): Set<number> {
    const replies = new Set<number>()
    let inReply = false
    for (let at = 0; at < turns.length; at++) {
        const turn = turns[at]
        if (turn.role === 'user' && userTurnWords(turn).trim()) {
            inReply = Boolean(turn.via)
            continue
        }
        if (inReply) replies.add(at)
    }
    return replies
}

export interface TurnFilters {
    onlyMine: boolean
    hideAgents: boolean
    hideBySettings: boolean
    hiddenTurns?: ReadonlySet<number>
    apiReplies?: ReadonlySet<number>
}

export type ChatFilter = 'mine' | 'agents' | 'settings'

const CHAT_FILTERS: readonly ChatFilter[] = ['mine', 'agents', 'settings']

const NOT_SAID_BY_THE_PERSON: ReadonlySet<ConversationPart['kind']> = new Set(['compact', 'hook', 'notice', 'task_result'])

/** A message the person sent: not another session's, nor a line the agent's program put in their seat (a compaction, a notice). */
function isPersonsTurn(turn: ConversationTurn): boolean {
    return turn.role === 'user' && !turn.via && turn.parts.some((part) => !NOT_SAID_BY_THE_PERSON.has(part.kind))
}

export function turnShown(turn: ConversationTurn, index: number, filters: TurnFilters): boolean {
    if (filters.onlyMine && !isPersonsTurn(turn)) return false
    if (filters.hiddenTurns?.has(index)) return false
    const fromOtherSession = Boolean(turn.via) || Boolean(filters.apiReplies?.has(index))
    return !(fromOtherSession && (filters.hideAgents || filters.hideBySettings))
}

function withFiltersOff(filters: TurnFilters, off: readonly ChatFilter[]): TurnFilters {
    return {
        ...filters,
        onlyMine: filters.onlyMine && !off.includes('mine'),
        hideAgents: filters.hideAgents && !off.includes('agents'),
        hideBySettings: filters.hideBySettings && !off.includes('settings')
    }
}

export interface FilteredOut {
    /** turns the filters hide, of those read now — Stop's prompts left out */
    hidden: number
    /** of them, the ones «Mine» hides */
    hiddenByMine: number
    /** the filters that are on and hide one of them */
    on: ChatFilter[]
    /** turning off every chip that is on (Mine, Agents) brings a turn back — false when the Settings choice still hides them */
    chipsReveal: boolean
}

/**
 * Every turn read is one the chat leaves out whatever its chips say — prompts Stop ended before an answer, their words
 * back in the message box: the chat reads as one with no conversation yet, not as a blank page (found-defects 12-07).
 */
export function onlyLeftOutTurns(turns: ConversationTurn[], filters: TurnFilters): boolean {
    if (turns.length === 0) return false
    const chipsOff = withFiltersOff(filters, CHAT_FILTERS)
    return !turns.some((turn, index) => turnShown(turn, index, chipsOff))
}

/**
 * A reply thread's pane before its first reply: «starting» while the child's agent is not up, then the plain empty
 * state. Up = its input line drawn, a turn running or a question on screen — a `--fork-session` Claude has no
 * conversation file until its first message, so a missing file alone kept the spinner (fb-1220 2025aa5c).
 * Null: the pane shows the turns, or a read failure.
 */
export function threadPaneWaiting(snapshot: Pick<ConversationSnapshot, 'unavailable' | 'turns' | 'inputShown' | 'working' | 'prompt'>): 'starting' | 'empty' | null {
    if (snapshot.unavailable === 'read-failed') return null
    if (!snapshot.unavailable) return snapshot.turns.length === 0 ? 'empty' : null
    return snapshot.inputShown || snapshot.working || snapshot.prompt ? 'empty' : 'starting'
}

export function turnsFilteredOut(turns: ConversationTurn[], filters: TurnFilters): FilteredOut | null {
    if (turns.length === 0) return null
    if (turns.some((turn, index) => turnShown(turn, index, filters))) return null
    const shownWith = (relaxed: TurnFilters): number[] => turns.flatMap((turn, index) => (turnShown(turn, index, relaxed) ? [index] : []))
    const unfiltered = shownWith(withFiltersOff(filters, CHAT_FILTERS))
    if (unfiltered.length === 0) return null
    const hidesAlone = (filter: ChatFilter): number => {
        const only = withFiltersOff(filters, CHAT_FILTERS.filter((other) => other !== filter))
        const shown = new Set(shownWith(only))
        return unfiltered.filter((index) => !shown.has(index)).length
    }
    const on = CHAT_FILTERS.filter((filter) => (filter === 'mine' ? filters.onlyMine : filter === 'agents' ? filters.hideAgents : filters.hideBySettings) && hidesAlone(filter) > 0)
    return {
        hidden: unfiltered.length,
        hiddenByMine: on.includes('mine') ? hidesAlone('mine') : 0,
        on,
        chipsReveal: shownWith(withFiltersOff(filters, ['mine', 'agents'])).length > 0
    }
}

export function returnedPromptTurns(turns: ConversationTurn[], returned: string | null, ts?: string | null): { prompt: number; markers: number[] } | null {
    if (!returned?.trim()) return null
    const markers: number[] = []
    let at = turns.length - 1
    for (; at >= 0; at--) {
        if (!onlyInterruptMarker(turns[at])) break
        markers.push(at)
    }
    const prompt = turns[at]
    if (!prompt || prompt.role !== 'user' || !sameWords(userTurnWords(prompt), returned)) return null
    if (ts !== undefined && ts !== null && prompt.ts !== ts) return null
    return { prompt: at, markers }
}

/**
 * What the composer's menu is completing: a `/command` (or Codex `$skill`) at a line's start, a skill after
 * a space mid-line (`inline` — c21d4b5a · 574c78e4), or an `@file`.
 */
export type Trigger =
    | { kind: 'slash'; prefix: '/' | '$'; query: string; start: number; inline?: boolean }
    | { kind: 'file'; query: string; start: number }
    | { kind: 'plugin'; char: string; query: string; start: number }

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A plugin's own menu (`mentions.trigger`): its character at the start or after a space, like `@`. */
function pluginTrigger(before: string, caret: number, chars: readonly string[]): Trigger | null {
    for (const char of chars) {
        const c = escapeRegExp(char)
        const found = new RegExp(`(?:^|\\s)${c}([^\\s${c}"]*)$`).exec(before)
        if (found) return { kind: 'plugin', char, query: found[1], start: caret - found[1].length - 1 }
    }
    return null
}

/**
 * `builtinsAtStartOnly` (Antigravity CLI 1.5.25, 75c9209c): agy runs a built-in (`/help`) only opening the message,
 * at offset 0 — a later one is words — but a skill anywhere after a space or a line break (it reads that skill's
 * SKILL.md; measured 2026-12-07). So offset 0 completes everything and any other `/` after whitespace skills only —
 * unlike Claude, whose `/` opening a later line lists the built-ins too.
 */
export function activeTrigger(text: string, caret: number, codex: boolean, builtinsAtStartOnly = false, pluginChars: readonly string[] = []): Trigger | null {
    const before = text.slice(0, caret)
    const plugin = pluginTrigger(before, caret, pluginChars)
    if (plugin) return plugin
    if (builtinsAtStartOnly) {
        const opening = /^\/([\w:.-]*)$/.exec(before)
        if (opening) return { kind: 'slash', prefix: '/', query: opening[1], start: 0 }
        const later = /\s\/([\w:.-]*)$/.exec(before)
        if (later) return { kind: 'slash', prefix: '/', query: later[1], start: caret - later[1].length - 1, inline: true }
        const atFile = /(?:^|\s)@([^\s@"]*)$/.exec(before)
        return atFile ? { kind: 'file', query: atFile[1], start: caret - atFile[1].length - 1 } : null
    }
    const slash = /(?:^|\n)([/$])([\w:.-]*)$/.exec(before)
    if (slash && (slash[1] === '/' || codex)) {
        return { kind: 'slash', prefix: slash[1] as '/' | '$', query: slash[2], start: caret - slash[2].length - 1 }
    }
    // After other words a skill still runs — Claude Code reads `… /climanager …` anywhere in a message, and
    // Codex a `$skill` mention. A path (`src/a`, `~/x`) is not after a space, so it never opens the menu.
    const inline = /[ \t]([/$])([\w:.-]*)$/.exec(before)
    if (inline && (inline[1] === '/' ? !codex : codex)) {
        return { kind: 'slash', prefix: inline[1] as '/' | '$', query: inline[2], start: caret - inline[2].length - 1, inline: true }
    }
    const file = /(?:^|\s)@([^\s@"]*)$/.exec(before)
    if (file) return { kind: 'file', query: file[1], start: caret - file[1].length - 1 }
    return null
}

/** A `/name` or `$name` standing on its own: at the start, or after a space or a line break. */
const COMMAND_WORD = /(^|\s)([/$])([\w:.-]+)(?=\s|$)/g

/** The text may name a command: worth asking for the list. */
export function mayNameCommand(text: string): boolean {
    return new RegExp(COMMAND_WORD.source).test(text)
}

/**
 * The draft cut into words and the commands among them, for painting only those blue (85259f8e · 1fcd9008 ·
 * e833d0b9). The same rule as the `/` menu: mid-message only a skill or the person's own command runs, and
 * a built-in only opening the message; a name the agent does not know (`/usr/bin`, a typo) stays words.
 */
export function commandPieces(text: string, commands: ChatCommand[], codex: boolean): { text: string; command: boolean }[] {
    return cutPieces(text, commandRanges(text, commands, codex)).map((piece) => ({ text: piece.text, command: piece.kind !== null }))
}

type PaintKind = 'command' | 'session' | 'plugin'
interface PaintRange {
    start: number
    end: number
    kind: PaintKind
}

/** Where commandPieces' blue words stand (the rule is there). */
function commandRanges(text: string, commands: ChatCommand[], codex: boolean, builtinsAtStartOnly = false): PaintRange[] {
    // agy: offset 0, as its menu (` /help` opens nothing on 1.5.25)
    const opening = builtinsAtStartOnly ? 0 : text.search(/\S/)
    const midPrefix = codex ? '$' : '/'
    const ranges: PaintRange[] = []
    for (const match of text.matchAll(COMMAND_WORD)) {
        const start = (match.index ?? 0) + match[1].length
        const prefix = match[2]
        const atOpening = start === opening
        const known = commands.some(
            (command) => command.name === match[3] && (command.trigger ?? '/') === prefix && (atOpening || (prefix === midPrefix && command.source !== 'builtin'))
        )
        if (known) ranges.push({ start, end: start + 1 + match[3].length, kind: 'command' })
    }
    return ranges
}

/** `(climanager://session/<ref>)` as the `@` menu writes it (sessionMentionText) — a ref is 8 to 36 hex digits and dashes. */
const SESSION_MENTION = /\(climanager:\/\/session\/([0-9a-fA-F][0-9a-fA-F-]{7,35})\)(?![0-9a-zA-Z-])/g

/**
 * Where the session mentions stand (a9ed0f1c): `<name> (climanager://session/<8>)` as the `@` menu leaves it.
 * The link always paints; the name before it too when `nameOf` knows that session and the words before the
 * link are its name (a session that is gone, or one the phone cannot look up, paints the link alone).
 */
function sessionRanges(text: string, nameOf?: (ref: string) => string | undefined): PaintRange[] {
    const ranges: PaintRange[] = []
    for (const match of text.matchAll(SESSION_MENTION)) {
        const at = match.index ?? 0
        const name = nameOf?.(match[1].toLowerCase())
        const named = name ? `${name} ` : ''
        const start = named && text.slice(0, at).endsWith(named) ? at - named.length : at
        // a name that itself holds a link shape: the whole mention takes the link already found inside its name
        while (ranges.length > 0 && ranges[ranges.length - 1].start >= start) ranges.pop()
        ranges.push({ start, end: at + match[0].length, kind: 'session' })
    }
    return ranges
}

/** Where the rows picked from a plugin's menu still stand, word for word (an edited one no longer paints). */
function pickedRanges(text: string, picked: readonly string[]): PaintRange[] {
    const ranges: PaintRange[] = []
    for (const pick of picked) {
        if (!pick) continue
        for (let at = text.indexOf(pick); at !== -1; at = text.indexOf(pick, at + pick.length)) ranges.push({ start: at, end: at + pick.length, kind: 'plugin' })
    }
    return ranges
}

const overlaps = (a: PaintRange, b: PaintRange): boolean => a.start < b.end && b.start < a.end

/** The text cut at the ranges (sorted, not overlapping), every character kept. */
function cutPieces(text: string, ranges: PaintRange[]): { text: string; kind: PaintKind | null }[] {
    const pieces: { text: string; kind: PaintKind | null }[] = []
    let last = 0
    for (const range of ranges) {
        // overlapping ranges would draw their words twice in the backdrop
        if (range.start < last) continue
        if (range.start > last) pieces.push({ text: text.slice(last, range.start), kind: null })
        pieces.push({ text: text.slice(range.start, range.end), kind: range.kind })
        last = range.end
    }
    if (last < text.length) pieces.push({ text: text.slice(last), kind: null })
    return pieces
}

/**
 * The draft cut for painting: the commands (commandPieces' rule, when `commands` is known), the sessions
 * picked with `@` (a9ed0f1c) and the rows picked from a plugin's menu (`picked`, the texts it put in the box).
 * A command word inside a session's name or a picked row is part of that piece.
 */
export function composerPieces(
    text: string,
    options: { commands: ChatCommand[] | null; codex: boolean; builtinsAtStartOnly?: boolean; sessionName?: (ref: string) => string | undefined; picked?: readonly string[] }
): { text: string; kind: PaintKind | null }[] {
    const sessions = sessionRanges(text, options.sessionName)
    const commands = options.commands ? commandRanges(text, options.commands, options.codex, options.builtinsAtStartOnly) : []
    const picks = pickedRanges(text, options.picked ?? []).filter((pick) => !sessions.some((session) => overlaps(pick, session)))
    const outside = commands.filter((command) => ![...sessions, ...picks].some((range) => overlaps(command, range)))
    // two picks from the same spot (one the start of the other): the longer one, so no tail is left unpainted
    return cutPieces(text, [...sessions, ...picks, ...outside].sort((a, b) => a.start - b.start || b.end - a.end))
}

/**
 * One quick-reply list serves both agents, but each runs a skill its own way — Claude `/eli5`, Codex `$eli5`
 * (e624ef79). The reply's opening word is retyped for this session's agent when this agent has a skill (or the
 * person's own command) of that name. A built-in `/` command, a name it does not know, and a word later in
 * the text stay as written.
 */
export function skillTriggerFor(text: string, commands: ChatCommand[], codex: boolean): string {
    const match = /^(\s*)([/$])([\w:.-]+)(?=\s|$)/.exec(text)
    if (!match) return text
    const [opening, space, prefix, name] = match
    const wanted = codex ? '$' : '/'
    if (prefix === wanted) return text
    // what is typed already runs here (a Codex built-in `/review`): left alone
    if (commands.some((command) => command.name === name && (command.trigger ?? '/') === prefix)) return text
    const known = commands.some((command) => command.name === name && (command.trigger ?? '/') === wanted && command.source !== 'builtin')
    return known ? `${space}${wanted}${name}${text.slice(opening.length)}` : text
}

/** `@path`, quoted when the path holds a space (the mention ends at a space otherwise). */
export function fileMention(path: string): string {
    return /\s/.test(path) ? `@"${path}"` : `@${path}`
}

// moved to shared (main also needs it for queued sends, F18)
export { terminalCommand } from '../../../../shared/conversation'

/** A file the chat's ＋ / paste / drop stored for a message (main chatAttachments.ts: `<tmp>/climanager-chat/<day>/<name>`). */
export interface AppAttachmentMention {
    path: string
    /** the stored name's extension, lower case, without the dot ('' when none) */
    extension: string
    image: boolean
}

const APP_ATTACHMENT = /(^|\s)@(\/\S*\/climanager-chat\/\S+)/g
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tif', 'tiff'])

/**
 * A sent message with the app's own attachment mentions (`@/var/folders/…/climanager-chat/2026-11-04/1793…-75f5.png`)
 * taken out: the person attached a file, they never typed that path — the bubble shows a chip for it (G7).
 * Other `@` mentions (a file the person named) stay text.
 */
export function splitAppAttachments(text: string): (string | AppAttachmentMention)[] {
    const out: (string | AppAttachmentMention)[] = []
    let last = 0
    for (const match of text.matchAll(APP_ATTACHMENT)) {
        const start = (match.index ?? 0) + match[1].length
        if (start > last) out.push(text.slice(last, start))
        const path = match[2]
        const name = path.slice(path.lastIndexOf('/') + 1)
        const dot = name.lastIndexOf('.')
        const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
        out.push({ path, extension, image: IMAGE_EXTENSIONS.has(extension) })
        last = start + 1 + path.length
    }
    if (last < text.length) out.push(text.slice(last))
    // the space that followed a chip is not part of the words
    return out.map((part, index) => (typeof part === 'string' && index > 0 && typeof out[index - 1] !== 'string' ? part.replace(/^\s+/, '') : part)).filter((part) => part !== '')
}

/** Rows the completion menu lists at most. */
const MENU_ROWS = 40

/** Picked in this chat (`usage`, per browser) plus run by the agent itself (`uses`, Claude's own count). */
function uses(command: ChatCommand, usage: Record<string, number>): number {
    return (usage[command.name] ?? 0) + (command.uses ?? 0)
}

/** The `/` menu: best match first, then the most used, user's own before built-ins, then by name. */
export function rankCommands(
    commands: ChatCommand[], trigger: Extract<Trigger, { kind: 'slash' }>, usage: Record<string, number>,
    openCode = commands.some(command => command.trigger === '@')
): ChatCommand[] {
    const query = trigger.query.toLowerCase()
    const wanted = commands.filter(
        (command) =>
            (trigger.prefix === '$' ? command.trigger === '$' : command.trigger !== '$') &&
            // mid-message only a skill or the person's own command runs; `/model` there is just words
            !(trigger.inline && command.source === 'builtin')
    )
    const scored = wanted
        .map((command) => {
            const name = command.name.toLowerCase()
            // OpenCode lists @skills alongside /commands. Enter on /new must keep /new, even with @new and @new-worktree.
            if (openCode && query && name === query) return { command, score: command.trigger === '@' ? 4 : 5 }
            const score = query === '' ? 1 : name.startsWith(query) ? 3 : name.split(/[:-]/).some((word) => word.startsWith(query)) ? 2 : name.includes(query) ? 1 : 0
            return { command, score }
        })
        .filter(({ score }) => score > 0)
    scored.sort(
        (a, b) =>
            b.score - a.score ||
            uses(b.command, usage) - uses(a.command, usage) ||
            Number(a.command.source === 'builtin') - Number(b.command.source === 'builtin') ||
            a.command.name.localeCompare(b.command.name)
    )
    return scored.slice(0, MENU_ROWS).map(({ command }) => command)
}

/** `text` with its `climanager://session/…` links cut out, in order (b2020233) — the terminal's matcher. */
export function splitSessionLinks(text: string): (string | { sessionLink: string })[] {
    const pattern = new RegExp(SESSION_LINK_REGEX.source, 'g')
    const out: (string | { sessionLink: string })[] = []
    let last = 0
    for (const match of text.matchAll(pattern)) {
        const start = match.index ?? 0
        if (start > last) out.push(text.slice(last, start))
        out.push({ sessionLink: match[0] })
        last = start + match[0].length
    }
    if (last < text.length) out.push(text.slice(last))
    return out
}

/** A whole inline code span that is one session link (`climanager://session/be5c9a25`). */
export function codeIsSessionLink(code: string): boolean {
    const parts = splitSessionLinks(code.trim())
    return parts.length === 1 && typeof parts[0] !== 'string'
}

/**
 * How long after a message went from the box, or after an IME composition ended, the send key in the now
 * empty box is not taken as «send the queued one now». Korean IME can deliver Enter twice — once while
 * composing (ignored) and again after the composition ends; the second one, or a double press, must not
 * push an older queued message out right behind the one just sent (fb-1123 00c4df83). A person's second,
 * deliberate press comes later than this.
 */
export const QUEUED_SEND_QUIET_MS = 400

/**
 * Whether the send key sends the first queued message now (fb-1123 00c4df83): pressed in an empty box while
 * something waits for the turn to end, with no question card, no message of the box on its way, and not as
 * the tail of a send or an IME composition. `sendKey`: the key would send a message (Enter, ⌘Enter when
 * Enter breaks the line, a phone's Return only when Return sends).
 */
export function sendsQueuedNow(key: {
    sendKey: boolean
    composing: boolean
    repeat: boolean
    boxEmpty: boolean
    queued: number
    question: boolean
    boxSending: boolean
    sinceSendMs: number
    sinceCompositionMs: number
}): boolean {
    return (
        key.sendKey &&
        !key.composing &&
        !key.repeat &&
        key.boxEmpty &&
        key.queued > 0 &&
        !key.question &&
        !key.boxSending &&
        key.sinceSendMs >= QUEUED_SEND_QUIET_MS &&
        key.sinceCompositionMs >= QUEUED_SEND_QUIET_MS
    )
}

/** The message box holds nothing: no words and no file — attaching, ready or failed (send-now's «empty box»). */
export function isComposerEmpty(text: string, attachments: readonly unknown[]): boolean {
    return text.trim() === '' && attachments.length === 0
}

/** The key that sends from the box, as the queued row names it; null where no key sends (a phone's Return breaks the line). */
export function sendKeyName(preferences: { enterSends?: boolean; returnSendsOnTouch?: boolean }, touch: boolean, mac: boolean): string | null {
    if (touch) return preferences.returnSendsOnTouch === true ? 'Return' : null
    if (preferences.enterSends !== false) return 'Enter'
    return mac ? '⌘Enter' : 'Ctrl+Enter'
}
