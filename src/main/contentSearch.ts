export interface SearchSender {
    once(event: 'destroyed', listener: () => void): unknown
    removeListener(event: 'destroyed', listener: () => void): unknown
    isDestroyed(): boolean
}

export const CANCELLED_SEARCH = { success: false, cancelled: true, results: [] }

interface RunningSearch {
    controller: AbortController
    onDestroyed: () => void
}

export class WindowSearches {
    private readonly running = new Map<SearchSender, RunningSearch>()

    start(sender: SearchSender): AbortSignal {
        this.cancel(sender)
        const controller = new AbortController()
        if (sender.isDestroyed()) {
            controller.abort()
            return controller.signal
        }
        const onDestroyed = (): void => this.cancel(sender)
        sender.once('destroyed', onDestroyed)
        this.running.set(sender, { controller, onDestroyed })
        return controller.signal
    }

    cancel(sender: SearchSender): void {
        const current = this.running.get(sender)
        if (!current) return
        this.running.delete(sender)
        sender.removeListener('destroyed', current.onDestroyed)
        current.controller.abort()
    }

    finish(sender: SearchSender, signal: AbortSignal): void {
        const current = this.running.get(sender)
        if (!current || current.controller.signal !== signal) return
        this.running.delete(sender)
        sender.removeListener('destroyed', current.onDestroyed)
    }
}
