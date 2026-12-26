import type { SessionScreenState } from '../shared/types'

/**
 * "Finished — not viewed yet": a session whose agent turn ended while the person was not looking at it.
 *
 * Idea from herdr (herdrdev/herdr ee5bfb5, `app/api_helpers.rs` `pane_agent_status(state, seen)`: an idle
 * pane that was not seen is Done). No code was copied; the rule is written here from the description.
 *
 * Kept out of SessionScreenStatusPoller so that later views (the Board and Map tabs in the backlog) can read
 * the same marks. The poller feeds it what it judged each tick; this module only decides which idle sessions
 * show as `done`.
 *
 * "Seen" is narrow on purpose: the main window is focused and the session is its active session or one of its
 * visible split panes. The Grid window, the Loop tab, a reply thread's side panel and the phone do not count.
 * Marks live in memory only — a restart forgets them.
 */
export class UnseenDone {
    /** session id → when its turn ended unseen (ms) */
    private readonly marks = new Map<string, number>()
    /** Hidden during work until we know whether this turn was a silent notice. */
    private readonly beforeWork = new Map<string, number>()
    private onScreen = new Set<string>()

    constructor(private readonly windowFocused: () => boolean) {}

    /** The sessions on the main window's screen (active session, visible split panes); empty while covered. */
    setOnScreen(ids: readonly string[]): void {
        this.onScreen = new Set(ids)
        // The phone poller may miss a brief visit between two ticks.
        if (this.windowFocused()) for (const id of ids) this.forget(id)
    }

    isSeen(id: string): boolean {
        return this.onScreen.has(id) && this.windowFocused()
    }

    /**
     * One judged state for one session. `previous` is what was judged on the tick before (undefined the first
     * time). Returns when the turn ended unseen, or null when the session should show as it was judged.
     *
     * Working hides the previous mark. A silent notice leaves it intact unless the person looked
     * in the meantime. An ordinary finish replaces it, and a question or error clears it.
     */
    observe(id: string, previous: SessionScreenState | undefined, next: SessionScreenState, now: number, silentNotice = false): number | null {
        if (next === 'working') {
            const since = this.marks.get(id)
            if (since !== undefined) {
                this.beforeWork.set(id, since)
                this.marks.delete(id)
            }
            if (this.beforeWork.has(id) && this.isSeen(id)) this.beforeWork.delete(id)
            return null
        }
        if (next !== 'idle') {
            this.forget(id)
            return null
        }
        if (previous === 'working') {
            const ended = silentNotice ? this.beforeWork.get(id) : now
            this.beforeWork.delete(id)
            if (ended !== undefined) this.marks.set(id, ended)
        }
        const since = this.marks.get(id)
        if (since === undefined) return null
        if (this.isSeen(id)) {
            this.marks.delete(id)
            return null
        }
        return since
    }

    forget(id: string): void {
        this.marks.delete(id)
        this.beforeWork.delete(id)
    }

    clear(): void {
        this.marks.clear()
        this.beforeWork.clear()
    }

    /** Sessions marked now, for tests and later views. */
    marked(): ReadonlyMap<string, number> {
        return this.marks
    }
}
