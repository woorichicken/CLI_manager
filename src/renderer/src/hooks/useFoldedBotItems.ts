import { useCallback, useState } from 'react'
import { BOT_ITEMS_PARTS, type BotItemsPart } from '../../../shared/botItems'

/** The folded parts of a bot's items list, one choice for every bot (d1831b21). */
export const FOLDED_BOT_ITEMS_KEY = 'bot-items-folded'

export function readFoldedBotItems(raw: string | null): BotItemsPart[] {
    try {
        const saved: unknown = JSON.parse(raw ?? '[]')
        return Array.isArray(saved) ? BOT_ITEMS_PARTS.filter((part) => saved.includes(part)) : []
    } catch {
        return []
    }
}

/** `openedAt`: the part whose count opened the list is unfolded for this look; the kept choice changes only by a press on a heading. */
export function useFoldedBotItems(openedAt: BotItemsPart | null): { isFolded: (part: BotItemsPart) => boolean; toggle: (part: BotItemsPart) => void } {
    const [kept, setKept] = useState(() => readFoldedBotItems(localStorage.getItem(FOLDED_BOT_ITEMS_KEY)))
    const [unfolded, setUnfolded] = useState(openedAt)
    const isFolded = useCallback((part: BotItemsPart) => part !== unfolded && kept.includes(part), [kept, unfolded])
    const toggle = useCallback((part: BotItemsPart) => {
        const others = kept.filter((name) => name !== part)
        const next = isFolded(part) ? others : [...others, part]
        setKept(next)
        setUnfolded((current) => (current === part ? null : current))
        localStorage.setItem(FOLDED_BOT_ITEMS_KEY, JSON.stringify(next))
    }, [isFolded, kept])
    return { isFolded, toggle }
}
