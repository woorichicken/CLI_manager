import { appLog, errorKind } from './appLog'

/** One thing tidied up before the first window: when it cannot be saved it waits for the next start, and the rest goes on. */
export function tidyAtStart(step: string, tidy: () => void): void {
    try {
        tidy()
    } catch (error) {
        appLog.event('not-tidied-at-start', { step, ...errorKind(error) })
    }
}
