/** The answer a message replies to: when it was given (to the second) and the words quoted from it. */
export interface ReplyTo {
    at: string | null
    quote: string
}

/** How much of an answer goes with a reply to all of it, and of words picked in it. */
export const REPLY_HEAD_MAX = 300
export const REPLY_PICK_MAX = 1500

/**
 * Claude Code runs a `/skill` only from a message this short: a longer paste it takes for quoted text, wraps in
 * `<pasted_content>` and answers as words (its records of 2.1.353: 3 lines ran, 5 and 15 did not).
 */
export const SKILL_LINES_MAX = 3
export const SKILL_CHARS_MAX = 800
/** Less of a longer quote than this says nothing. */
const SKILL_QUOTE_MIN = 40

const HEAD = '[Reply] To your answer'
const WHICH = '\\[Reply\\] To your answer(?: of (\\d{4}-\\d\\d-\\d\\d) (\\d\\d:\\d\\d:\\d\\d) \\(UTC([+-]\\d\\d:\\d\\d)\\))?:'
const BEFORE = new RegExp(`^\\s*${WHICH}\\n((?:>[^\\n]*(?:\\n|$))+)\\n?`)
const AFTER = new RegExp(`\\n{1,2}${WHICH}[\\n ]((?:>[^\\n]*(?:\\n|$))+)\\s*$`)
const BARE_COMMAND = /^(\s*\/\S+) (?=\[Reply\] To your answer)/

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
    return `${HEAD}${when ? ` of ${when}` : ''}:`
}

/** The message as the agent gets it: which answer, its words quoted, the person's own. `after` a `/skill`, which has to open it. */
export function withReply(reply: ReplyTo, words: string, place: 'before' | 'after' = 'before'): string {
    const quoted = reply.quote.split(/\r\n?|\n/).map((line) => (line.trim() ? `> ${line.trimEnd()}` : '>')).join('\n')
    const block = `${headOf(reply)}\n${quoted}`
    return place === 'after' ? `${words.trimEnd()}\n\n${block}` : `${block}\n\n${words}`
}

/**
 * The same after a `/skill` for Claude Code: the quote is one line under the words, cut to what still runs. Null when they
 * leave it no room.
 */
export function withSkillReply(reply: ReplyTo, words: string): string | null {
    const opening = `${words.trimEnd()}\n${headOf(reply)} > `
    const quote = reply.quote.replace(/\s+/g, ' ').trim()
    const room = SKILL_CHARS_MAX - opening.length
    if (opening.split(/\r\n?|\n/).length > SKILL_LINES_MAX || room < Math.min(SKILL_QUOTE_MIN, quote.length)) return null
    return `${opening}${cutQuote(quote, room)}`
}

/** A message one of the two made, taken apart again; any other comes back as its words. */
export function splitReply(message: string): { reply: ReplyTo | null; words: string } {
    if (!message.includes(HEAD)) return { reply: null, words: message }
    // Claude Code records `/skill` and what follows on the next line as one line
    const text = message.replace(/\r\n?/g, '\n').replace(BARE_COMMAND, '$1\n')
    const opensWithCommand = /^\s*\//.test(text)
    const found = (opensWithCommand ? AFTER : BEFORE).exec(text)
    if (!found) return { reply: null, words: message }
    const [whole, day, time, zone, quoted] = found
    const at = day ? new Date(`${day}T${time}${zone}`) : null
    return {
        reply: {
            at: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null,
            quote: quoted.replace(/\n$/, '').split('\n').map((line) => line.replace(/^> ?/, '')).join('\n')
        },
        words: opensWithCommand ? text.slice(0, found.index) : text.slice(whole.length)
    }
}

/** Two drafts in one box: it holds one quote, so the first's stays a quote and the second's stands among the words. */
export function joinMessages(first: string, second: string, gap = '\n'): string {
    const one = splitReply(first)
    const two = splitReply(second)
    const reply = one.reply ?? two.reply
    const words = [one.words, one.reply && two.reply ? second : two.words].filter((part) => part.trim()).join(gap)
    return reply ? withReply(reply, words) : words
}
