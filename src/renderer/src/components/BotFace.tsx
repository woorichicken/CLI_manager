import type { ReactElement, ReactNode } from 'react'
import { Bot } from 'lucide-react'
import { useBotPicture, type BotFaceInfo } from '../hooks/useBotFaces'

/** What a bot's tooltip starts with: its shown name, and the real one wherever they differ. */
export function botFaceTitle(bot: Pick<BotFaceInfo, 'name' | 'displayName' | 'hostName'>): string {
    const real = bot.hostName ? `${bot.name} on ${bot.hostName}` : bot.name
    return bot.displayName && bot.displayName !== bot.name ? `${bot.displayName} — bot: ${real}` : real
}

/**
 * A bot's picture, drawn the same wherever the bot is (decision 0027): round, in its slot. Without one, `fallback` —
 * the bot icon, or null where the place has its own.
 */
export function BotFace({ bot, size, awake = true, fallback }: { bot: BotFaceInfo; size: number; awake?: boolean; fallback?: ReactNode }): ReactElement {
    const picture = useBotPicture(bot)
    if (picture) {
        return (
            <img
                src={picture}
                alt=""
                draggable={false}
                data-bot-face={bot.name}
                className={`shrink-0 rounded-full object-cover ${awake ? '' : 'opacity-60'}`}
                style={{ width: size, height: size }}
            />
        )
    }
    return <>{fallback === undefined ? <Bot size={size} className={`shrink-0 ${awake ? 'text-sky-300' : 'text-gray-500'}`} /> : fallback}</>
}
