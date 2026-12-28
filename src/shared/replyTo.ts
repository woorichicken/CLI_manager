export interface ReplyTo {
    target?: 'user'
    at: string | null
    quote: string
}

export interface FileComment {
    path: string
    section: string | null
    quote: string
}

export interface Quotes {
    reply?: ReplyTo | null
    comment?: FileComment | null
}

/** How much of an answer goes with a reply to all of it, and of words picked in it or in a file. */
export const REPLY_HEAD_MAX = 300
export const REPLY_PICK_MAX = 1500
export const SECTION_MAX = 80

/**
 * Claude Code runs a `/skill` only from a message this short: a longer paste it takes for quoted text, wraps in
 * `<pasted_content>` and answers as words (its records of 2.1.353: 3 lines ran, 5 and 15 did not).
 */
export const SKILL_LINES_MAX = 3
export const SKILL_CHARS_MAX = 800
/** Less of a longer quote than this says nothing. */
const SKILL_QUOTE_MIN = 40

const PREFIX = '[Reply] To '
const ANSWER = 'your answer'
const MY_MESSAGE = 'my message'
const WHICH = '\\[Reply\\] To (your answer|my message)(?: of (\\d{4}-\\d\\d-\\d\\d) (\\d\\d:\\d\\d:\\d\\d) \\(UTC([+-]\\d\\d:\\d\\d)\\))?:'
const FILE_HEAD = '[Comment] On this part of '
const QUOTED = '("(?:[^"\\\\\\n]|\\\\.)*")'
const WHERE = `\\[Comment\\] On this part of ${QUOTED}(?: \\(under ${QUOTED}\\))?:`
const before = (head: string): RegExp => new RegExp(`^\\s*${head}\\n((?:>[^\\n]*(?:\\n|$))+)\\n?`)
const after = (head: string): RegExp => new RegExp(`\\n{1,2}${head}[\\n ]((?:>[^\\n]*(?:\\n|$))+)\\s*$`)
const BEFORE = before(WHICH)
const AFTER = after(WHICH)
const FILE_BEFORE = before(WHERE)
const FILE_AFTER = after(WHERE)
const BARE_COMMAND = /^(\s*\/\S+) (?=\[Reply\] To (?:your answer|my message)|\[Comment\] On this part of ")/

function stamp(at: string | null): string | null {
    const date = at ? new Date(at) : null
    if (!date || Number.isNaN(date.getTime())) return null
    const pad = (n: number): string => String(n).padStart(2, '0')
    const offset = -date.getTimezoneOffset()
    const zone = `${offset >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} (UTC${zone})`
}

/** Cut to `max` characters, never through an emoji's surrogate pair. */
export function cutQuote(words: string, max: number): string {
    const text = words.trim()
    if (text.length <= max) return text
    return `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`
}

const headOf = (reply: ReplyTo): string => {
    const when = stamp(reply.at)
    return `${PREFIX}${reply.target === 'user' ? MY_MESSAGE : ANSWER}${when ? ` of ${when}` : ''}:`
}
const fileHeadOf = ({ path, section }: FileComment): string => `${FILE_HEAD}${JSON.stringify(path)}${section ? ` (under ${JSON.stringify(section)})` : ''}:`

function withBlock(head: string, quote: string, words: string, place: 'before' | 'after'): string {
    const quoted = quote.split(/\r\n?|\n/).map((line) => (line.trim() ? `> ${line.trimEnd()}` : '>')).join('\n')
    const block = `${head}\n${quoted}`
    return place === 'after' ? `${words.trimEnd()}\n\n${block}` : `${block}\n\n${words}`
}

/** The message as the agent gets it: which answer, its words quoted, the person's own. `after` a `/skill`, which has to open it. */
export function withReply(reply: ReplyTo, words: string, place: 'before' | 'after' = 'before'): string {
    return withBlock(headOf(reply), reply.quote, words, place)
}

/** The same with a place in a file, and with an answer and a file at once: the file stands next to the words. */
export function withQuotes({ reply, comment }: Quotes, words: string, place: 'before' | 'after' = 'before'): string {
    const said = comment ? withBlock(fileHeadOf(comment), comment.quote, words, place) : words
    return reply ? withReply(reply, said, place) : said
}

/**
 * The same after a `/skill` for Claude Code: each quote is one line under the words, cut to what still runs. Null when they
 * leave no room.
 */
export function withSkillQuotes({ reply, comment }: Quotes, words: string): string | null {
    const parts = [...(comment ? [{ head: fileHeadOf(comment), quote: comment.quote }] : []), ...(reply ? [{ head: headOf(reply), quote: reply.quote }] : [])]
        .map(({ head, quote }) => ({ opening: `\n${head} > `, quote: quote.replace(/\s+/g, ' ').trim() }))
    const said = words.trimEnd()
    const room = SKILL_CHARS_MAX - said.length - parts.reduce((sum, { opening }) => sum + opening.length, 0)
    const share = Math.floor(room / parts.length)
    if (said.split(/\r\n?|\n/).length + parts.length > SKILL_LINES_MAX || parts.some(({ quote }) => share < Math.min(SKILL_QUOTE_MIN, quote.length))) return null
    return said + parts.map(({ opening, quote }) => `${opening}${cutQuote(quote, share)}`).join('')
}

const quoteIn = (quoted: string): string => quoted.replace(/\n$/, '').split('\n').map((line) => line.replace(/^> ?/, '')).join('\n')

function unquote(text: string | undefined): string | null {
    if (text === undefined) return null
    try {
        return JSON.parse(text) as string
    } catch {
        return null
    }
}

/** A message made here, taken apart again; any other comes back as its words. */
export function splitReply(message: string): { reply: ReplyTo | null; comment?: FileComment; words: string } {
    if (!message.includes(PREFIX) && !message.includes(FILE_HEAD)) return { reply: null, words: message }
    // Claude Code records `/skill` and what follows on the next line as one line
    let text = message.replace(/\r\n?/g, '\n').replace(BARE_COMMAND, '$1\n')
    const opensWithCommand = /^\s*\//.test(text)
    const without = (found: RegExpExecArray): string => (opensWithCommand ? text.slice(0, found.index) : text.slice(found[0].length))
    let reply: ReplyTo | null = null
    let comment: FileComment | undefined
    const answer = (opensWithCommand ? AFTER : BEFORE).exec(text)
    if (answer) {
        const [, target, day, time, zone, quoted] = answer
        const at = day ? new Date(`${day}T${time}${zone}`) : null
        reply = { ...(target === MY_MESSAGE ? { target: 'user' as const } : {}), at: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null, quote: quoteIn(quoted) }
        text = without(answer)
    }
    const place = (opensWithCommand ? FILE_AFTER : FILE_BEFORE).exec(text)
    const path = unquote(place?.[1])
    if (place && path) {
        comment = { path, section: unquote(place[2]), quote: quoteIn(place[3]) }
        text = without(place)
    }
    if (!reply && !comment) return { reply: null, words: message }
    return { reply, ...(comment ? { comment } : {}), words: text }
}

/** Two drafts in one box: it holds one quote of a kind, so the first's stay quotes and the second's stand among the words. */
export function joinMessages(first: string, second: string, gap = '\n'): string {
    const one = splitReply(first)
    const two = splitReply(second)
    const left: Quotes = { reply: one.reply && two.reply, comment: one.comment && two.comment }
    const leftWhole = Boolean(left.reply) === Boolean(two.reply) && Boolean(left.comment) === Boolean(two.comment)
    const rest = !left.reply && !left.comment ? two.words : leftWhole ? second : withQuotes(left, two.words)
    const words = [one.words, rest].filter((part) => part.trim()).join(gap)
    return withQuotes({ reply: one.reply ?? two.reply, comment: one.comment ?? two.comment }, words)
}
