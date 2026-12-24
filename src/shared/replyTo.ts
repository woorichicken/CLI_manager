/** The answer a message replies to: when it was given (to the second) and the words quoted from it. */
export interface ReplyTo {
    at: string | null
    quote: string
}

/** How much of an answer goes with a reply to all of it, and of words picked in it. */
export const REPLY_HEAD_MAX = 300
export const REPLY_PICK_MAX = 1500

const HEAD = '[Reply] To your answer'
const BLOCK = '\\[Reply\\] To your answer(?: of (\\d{4}-\\d\\d-\\d\\d) (\\d\\d:\\d\\d:\\d\\d) \\(UTC([+-]\\d\\d:\\d\\d)\\))?:\\n((?:>[^\\n]*(?:\\n|$))+)'
const BEFORE = new RegExp(`^\\s*${BLOCK}\\n?`)
const AFTER = new RegExp(`\\n\\n${BLOCK}\\s*$`)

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

/**
 * The message as the agent gets it: which answer, its words quoted, the person's own. The quote goes `after` a `/skill`,
 * which an agent runs only when the message opens with it.
 */
export function withReply(reply: ReplyTo, words: string, place: 'before' | 'after' = 'before'): string {
    const when = stamp(reply.at)
    const quoted = reply.quote.split(/\r\n?|\n/).map((line) => (line.trim() ? `> ${line.trimEnd()}` : '>')).join('\n')
    const block = `${HEAD}${when ? ` of ${when}` : ''}:\n${quoted}`
    return place === 'after' ? `${words.trimEnd()}\n\n${block}` : `${block}\n\n${words}`
}

/** A message `withReply` made, taken apart again; any other comes back as its words. */
export function splitReply(message: string): { reply: ReplyTo | null; words: string } {
    if (!message.includes(HEAD)) return { reply: null, words: message }
    const text = message.replace(/\r\n?/g, '\n')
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
