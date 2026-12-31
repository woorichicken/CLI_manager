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

/** The searches a window has going, by name: one takes the place of the one with its name. */
export class WindowSearches {
    private readonly running = new Map<SearchSender, Map<string, RunningSearch>>()

    start(sender: SearchSender, name = ''): AbortSignal {
        this.cancel(sender, name)
        const controller = new AbortController()
        if (sender.isDestroyed()) {
            controller.abort()
            return controller.signal
        }
        const onDestroyed = (): void => this.cancel(sender, name)
        sender.once('destroyed', onDestroyed)
        this.running.set(sender, (this.running.get(sender) ?? new Map<string, RunningSearch>()).set(name, { controller, onDestroyed }))
        return controller.signal
    }

    cancel(sender: SearchSender, name = ''): void {
        this.remove(sender, name)?.controller.abort()
    }

    finish(sender: SearchSender, signal: AbortSignal, name = ''): void {
        if (this.running.get(sender)?.get(name)?.controller.signal === signal) this.remove(sender, name)
    }

    get size(): number {
        return this.running.size
    }

    private remove(sender: SearchSender, name: string): RunningSearch | undefined {
        const searches = this.running.get(sender)
        const search = searches?.get(name)
        if (!searches || !search) return undefined
        searches.delete(name)
        if (searches.size === 0) this.running.delete(sender)
        sender.removeListener('destroyed', search.onDestroyed)
        return search
    }
}
