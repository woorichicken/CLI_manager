import type { ConversationSnapshot } from '../../../shared/conversation'

/** The turns read for one line: an answer can be followed by a notice turn with no words of the agent's. */
export const TURNS_READ = 3
export const LAST_WORDS_MAX = 240

/** The agent's last words as one line: the last paragraph of its last answer, where a question in plain words is. */
export function lastWordsOf(snapshot: Pick<ConversationSnapshot, 'turns'> | null): string {
    return closingLine(lastAnswerOf(snapshot))
}

export function lastAnswerOf(snapshot: Pick<ConversationSnapshot, 'turns'> | null): string {
    for (const turn of [...(snapshot?.turns ?? [])].reverse()) {
        if (turn.role !== 'assistant') continue
        const said = turn.parts.flatMap(part => (part.kind === 'text' && !part.error && part.phase !== 'commentary' && part.text.trim() ? [part.text] : []))
        const last = said.at(-1)
        if (last) return last
    }
    return ''
}

export function closingLine(answer: string): string {
    const paragraph = answer.split(/\n{2,}/).map(plainLine).filter(Boolean).at(-1) ?? ''
    if (paragraph.length > 80 && /[?？]$/.test(paragraph)) {
        const question = paragraph.split(/(?<=[.!?。！？])\s+/).at(-1)
        if (question) return question.slice(0, LAST_WORDS_MAX)
    }
    return paragraph.slice(0, LAST_WORDS_MAX)
}

function plainLine(paragraph: string): string {
    return paragraph
        .replace(/^```.*$/gm, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/^\s*(?:#{1,6}|[-*>]|\d+\.)\s+/gm, '')
        .replace(/(\*\*|__|`)/g, '')
        .replace(/\s+/g, ' ')
        .trim()
}
