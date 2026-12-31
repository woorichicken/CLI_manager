/**
 * The question asked before a session ends (fb-1204b e2cc5193). Pure, so the wording and the button order are tested
 * without Electron; App's handleRemoveSession shows it with main's native message box.
 *
 * The buttons keep the old two-button order — Cancel, then ending this session — and add «and the ones under it»
 * last: a press of Enter (the default) ends this session alone, and a test that answers «button 1» means the same
 * thing as before.
 */

import { remoteCodeFolder, remoteCodeLog, remoteHostLabel } from '../../../shared/remoteSession'
import type { SessionRelation, TerminalSession, Workspace, WorkspaceFolder } from '../../../shared/types'
import { sessionsBelow, unlistedSessionIds } from './relatedSessions'
import { sessionsInSidebarOrder } from './sessionNavigation'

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

/** The sessions a person hid that are under it in the Tree, wherever they live: no way of ending it ends them. */
export function countHiddenBelow(relations: SessionRelation[], sessionId: string, workspaces: Workspace[], folders: WorkspaceFolder[]): number {
    const unlisted = unlistedSessionIds(relations, workspaces)
    const entries = sessionsInSidebarOrder(workspaces, folders, true, true).filter(({ session }) => session.putAway || session.id === sessionId || !unlisted.has(session.id))
    return sessionsBelow(relations, sessionId, entries).filter(row => row.session.putAway).length
}

function keptProjects(sessions: readonly Pick<TerminalSession, 'name' | 'remote'>[]): string {
    const projects = sessions.flatMap(({ name, remote }) => {
        if (!remote?.code) return []
        const { id } = remote.code
        const log = remote.command ? `\nLog · ${remoteCodeLog(id)}` : ''
        return [`${name} · ${remoteHostLabel(remote.host)}\n${remoteCodeFolder(id)}${log}`]
    })
    if (!projects.length) return ''
    const shown = projects.slice(0, END_PROMPT_NAMES)
    if (shown.length < projects.length) shown.push(`…and ${projects.length - shown.length} more`)
    return [projects.length === 1 ? 'The project stays on the host after the session ends.' : 'Projects stay on their hosts after sessions end.', ...shown].join('\n')
}

/**
 * The dialog for ending `name`, or null when nothing needs asking: no project sent, no session under it and nothing running (or the
 * running check skipped, as ⌘W skips it). `below` are the ones «End All» ends. `hiddenBelow` go on whatever is pressed:
 * a dialog says so, but they are no reason to ask.
 */
export function endSessionPrompt(name: string, below: readonly string[], running: boolean, hiddenBelow = 0, sessions: readonly Pick<TerminalSession, 'name' | 'remote'>[] = []): EndPrompt | null {
    const kept = keptProjects(sessions)
    const hiddenLine = hiddenBelow === 0 ? null : hiddenBelow === 1 ? '1 hidden session under it keeps running.' : `${hiddenBelow} hidden sessions under it keep running.`
    if (below.length === 0) {
        if (!running && !kept) return null
        const detail = [running && 'What runs in it is stopped, and it leaves the list.', hiddenLine, kept].filter(Boolean).join('\n\n')
        return {
            type: 'warning',
            title: running ? 'Terminate Session' : 'End Session',
            message: `End “${name}”?`,
            ...(detail ? { detail } : {}),
            buttons: ['Cancel', running ? 'Terminate' : 'End Session'],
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
    // last: «Its» above would be read as the hidden session's
    if (hiddenLine) lines.push(hiddenLine)
    if (kept) lines.push('', kept)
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
