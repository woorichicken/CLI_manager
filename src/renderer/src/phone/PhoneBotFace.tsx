import { useState, type ReactElement, type ReactNode } from 'react'
import { PHONE_API } from '../../../shared/phone'
import { useReducedMotion, useStillPicture } from '../hooks/useStillPicture'

/**
 * A bot's picture on the phone, in its row's icon slot; `fallback` without one, or when it does not load. As on the Mac a
 * GIF moves only with `moves` (the Bots group), and stands on its first frame elsewhere or under «Reduce motion».
 */
export function PhoneBotFace({ bot, moves = false, fallback = null }: { bot?: { name: string; picture?: string }; moves?: boolean; fallback?: ReactNode }): ReactElement {
    const [failed, setFailed] = useState<string | null>(null)
    const reduced = useReducedMotion()
    const version = bot?.picture
    const address = bot && version ? `${PHONE_API.bots}/${encodeURIComponent(bot.name)}/picture?v=${encodeURIComponent(version)}` : null
    const moving = moves && !reduced
    const still = useStillPicture(moving ? null : address)
    const shown = moving ? address : still
    if (!version || !shown || failed === version) return <>{fallback}</>
    return <img src={shown} alt="" draggable={false} className="phone-row-icon phone-bot-face" data-testid="phone-bot-face" onError={() => setFailed(version)} />
}
