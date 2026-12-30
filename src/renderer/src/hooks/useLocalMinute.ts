import { useEffect, useState } from 'react'
import { localMinute } from '../../../shared/itemDue'

const MINUTE_MS = 60_000

/** `localMinute()`, drawn again when the minute turns — and with it the day. */
export function useLocalMinute(): string {
    const [, tick] = useState(0)
    const minute = localMinute()
    useEffect(() => {
        const timer = setTimeout(() => tick((n) => n + 1), MINUTE_MS - (Date.now() % MINUTE_MS))
        return () => clearTimeout(timer)
    })
    return minute
}
