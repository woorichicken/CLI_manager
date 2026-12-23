import { useState, type ReactElement, type ReactNode } from 'react'
import { PHONE_API } from '../../../shared/phone'

/** A bot's picture on the phone, in its row's icon slot; `fallback` without one, or when it does not load. */
export function PhoneBotFace({ bot, fallback = null }: { bot?: { name: string; picture?: string }; fallback?: ReactNode }): ReactElement {
    const [failed, setFailed] = useState<string | null>(null)
    if (!bot?.picture || failed === bot.picture) return <>{fallback}</>
    const version = bot.picture
    return (
        <img
            src={`${PHONE_API.bots}/${encodeURIComponent(bot.name)}/picture?v=${encodeURIComponent(version)}`}
            alt=""
            draggable={false}
            className="phone-row-icon phone-bot-face"
            data-testid="phone-bot-face"
            onError={() => setFailed(version)}
        />
    )
}
