/**
 * The question asked before a session ends (fb-1204b e2cc5193). Pure, so the wording and the button order are tested
 * without Electron; App's handleRemoveSession shows it with main's native message box.
 *
 * The buttons keep the old two-button order — Cancel, then ending this session — and add «and the ones under it»
 * last: a press of Enter (the default) ends this session alone, and a test that answers «button 1» means the same
 * thing as before.
 */

/** How many names the dialog lists before «and N more». */
export const END_PROMPT_NAMES = 5

export type EndChoice = 'cancel' | 'this' | 'all'

export interface EndPrompt {
    type: 'warning'
    title: string
    message: string
    detail?: string
    buttons: string[]
    defaultId: number
    cancelId: number
}

/**
 * The dialog for ending `name`, or null when nothing needs asking: no session under it and nothing running (or the
 * running check skipped, as ⌘W skips it).
 */
export function endSessionPrompt(name: string, below: readonly string[], running: boolean): EndPrompt | null {
    if (below.length === 0) {
        if (!running) return null
        return {
            type: 'warning',
            title: 'Terminate Session',
            message: 'Do you want to terminate running processes?',
            buttons: ['Cancel', 'Terminate'],
            defaultId: 1,
            cancelId: 0
        }
    }
    const count = below.length
    const shown = below.slice(0, END_PROMPT_NAMES).map(entry => `• ${entry}`)
    if (count > END_PROMPT_NAMES) shown.push(`…and ${count - END_PROMPT_NAMES} more`)
    const lines = [
        `${count === 1 ? '1 session sits' : `${count} sessions sit`} under it:`,
        ...shown,
        '',
        `End This Only leaves ${count === 1 ? 'it' : 'them'} running.`,
        // End All does not ask again about what runs in them (PR #291 review 3): said here instead
        `End All stops whatever runs in ${count === 1 ? 'it' : 'them'} too.`
    ]
    if (running) lines.push('Its running processes will be terminated.')
    return {
        type: 'warning',
        title: 'End Session',
        message: `End “${name}”?`,
        detail: lines.join('\n'),
        buttons: ['Cancel', 'End This Only', `End All ${count + 1}`],
        defaultId: 1,
        cancelId: 0
    }
}

/** What a press of button `response` in `endSessionPrompt`'s dialog means. */
export function endChoice(prompt: EndPrompt, response: number): EndChoice {
    if (response === prompt.cancelId || response < 0 || response >= prompt.buttons.length) return 'cancel'
    return response === 2 && prompt.buttons.length === 3 ? 'all' : 'this'
}
