import type { ConversationTurn } from '../shared/conversation'
import { botPreamble } from '../shared/bots'

function escaped(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * What the Chat shows of a bot's user turn that went with the bot preamble in front (a wake's new conversation, or the
 * first message the Chat sent to a bot session its row opened): the person's words only, the turn's `botPreamble`
 * holding the preamble (the bubble says it went with them). Turns without it come back as they were (the same objects).
 */
export function stripBotPreamble(turns: ConversationTurn[], bot: string): ConversationTurn[] {
    const head = new RegExp(`^\\s*${escaped(botPreamble(bot))}(?:[ \\t]*(?:\\r?\\n)+|[ \\t]+|$)`)
    let changed = false
    const out = turns.map((turn) => {
        if (turn.role !== 'user') return turn
        const at = turn.parts.findIndex((part) => part.kind === 'text')
        const part = turn.parts[at]
        if (!part || part.kind !== 'text' || !head.test(part.text)) return turn
        changed = true
        const parts = turn.parts.slice()
        parts[at] = { ...part, text: part.text.replace(head, '') }
        return { ...turn, parts, botPreamble: botPreamble(bot) }
    })
    return changed ? out : turns
}
