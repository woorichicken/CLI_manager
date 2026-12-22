/**
 * Whether a Claude hook's `running` still holds. Claude Code calls no Stop hook when the person interrupts a turn
 * (Esc): its UserPromptSubmit fired, its Stop never does (2.1.345, recorded 2026-12-12), so the hook's `running`
 * would stand until the next prompt. The screen settles it: once Claude's empty input box shows with no turn in
 * progress, read after the prompt was submitted, the turn is over whatever the hook last said.
 */

export const HOOK_RUNNING_GRACE_MS = 3000

export interface HookRunningInput {
    status?: string
    source?: string
    at?: number
}

export interface ScreenRead {
    /** The screen ends in the agent's empty input box with no turn in progress (screenShowsIdleInputBox). */
    idleBox: boolean
    readAt?: number
}

export function hookSaysRunning(hook: HookRunningInput | null | undefined, screen: ScreenRead, now: number): boolean {
    if (hook?.source !== 'hook' || hook.status !== 'running') return false
    if (!screen.idleBox) return true
    const submittedAt = hook.at ?? 0
    if ((screen.readAt ?? now) < submittedAt) return true
    return now < submittedAt + HOOK_RUNNING_GRACE_MS
}

export interface ShownScreen {
    busy: boolean
    idleBox: boolean
}

/**
 * The hook status with `awaitingInput` dropped once the screen shows the question is over. Claude Code calls no hook
 * when the person answers a permission prompt or a question card, so the mark would stand until the turn ends
 * (fb-1222 a594e663); its 60-second «waiting for your input» nudge leaves one on a session that asks nothing.
 */
export function settleHookAwaiting<T extends HookRunningInput & { awaitingInput?: boolean }>(
    hook: T | null, screen: () => ShownScreen, now: number
): T | null {
    if (!hook || hook.awaitingInput !== true || now < (hook.at ?? 0) + HOOK_RUNNING_GRACE_MS) return hook
    const { busy, idleBox } = screen()
    return busy || idleBox ? { ...hook, awaitingInput: false } : hook
}
