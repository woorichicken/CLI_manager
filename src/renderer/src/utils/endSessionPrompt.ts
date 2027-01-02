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

type EndingSession = Pick<TerminalSession, 'name' | 'remote' | 'fromOtherMac'> & { hostAway?: boolean }

export const SHOW_CLOSED_HERE = 'Choose Show next to “removed here” in the sidebar to bring it back.'

export function withClosedHereHint<T extends { message: string; detail?: string }>(prompt: T, sessions: readonly EndingSession[]): T {
    if (!sessions.some(session => session.remote?.hostOwned || session.fromOtherMac)) return prompt
    const hint = sessions.length === 1 ? SHOW_CLOSED_HERE
        : 'Sessions from other Macs keep running. To bring them back, choose Show next to “removed here” in the sidebar.'
    return prompt.detail ? { ...prompt, detail: `${prompt.detail}\n\n${hint}` } : { ...prompt, message: `${prompt.message} ${hint}` }
}

/** Where a session goes on after it is ended here: on the Mac that owns it, for the Mac that opened it, or in the person's own tmux. */
export function runsOnAfterEnd({ remote, fromOtherMac }: Omit<EndingSession, 'name'>): string | null {
    if (fromOtherMac) return `for ${fromOtherMac.from}`
    if (remote?.hostOwned) return `on ${remoteHostLabel(remote.host)}`
    if (remote?.tmux?.socket === 'default') return `in tmux on ${remoteHostLabel(remote.host)}`
    return null
}

const countGoingOn = (sessions: readonly EndingSession[]): number => sessions.filter((session) => runsOnAfterEnd(session) !== null).length
const leaveUnstopped = (going: number): string => `${going} of them ${going === 1 ? 'leaves the list and is' : 'leave the list and are'} not stopped`
const awayHost = (session: EndingSession | undefined): string | null => session?.remote && session.hostAway && !runsOnAfterEnd(session) ? remoteHostLabel(session.remote.host) : null
function mayRunOn(sessions: readonly EndingSession[]): string[] {
    const hosts = sessions.map(awayHost)
    return [...new Set(hosts)].flatMap((host) => host ? [`${hosts.filter((one) => one === host).length} of them may keep running on ${host}`] : [])
}

function endAllLine(all: string, endedGoesOn: boolean, below: readonly EndingSession[], count: number): string {
    const [it, they] = count === 1 ? ['it', 'it'] : ['them', 'they']
    const going = countGoingOn(below)
    const too = endedGoesOn ? '' : ' too'
    const away = mayRunOn(below)
    if (count === 1 && away.length) return `${all} takes it off the list too; it may keep running on ${awayHost(below[0])}.`
    if (away.length) {
        const rest = [...(going ? [leaveUnstopped(going)] : []), ...away].join(', and ')
        return below.every((one) => awayHost(one) || runsOnAfterEnd(one)) ? `${all} takes them off the list too; ${rest}.` : `${all} stops whatever runs in them${too}, but ${rest}.`
    }
    if (going === 0) return `${all} stops whatever runs in ${it}${too}.`
    if (going === count) return `${all} takes ${it} off the list too; ${they} ${count === 1 ? 'is' : 'are'} not stopped.`
    return `${all} stops whatever runs in them${too}, but ${leaveUnstopped(going)}.`
}

export function terminateAllPrompt(sessions: readonly (EndingSession & Pick<TerminalSession, 'putAway'>)[], running: boolean): { title: string; message: string } {
    const going = countGoingOn(sessions)
    const hidden = sessions.filter(({ putAway, remote, fromOtherMac }) => putAway && !remote?.hostOwned && !fromOtherMac).length
    const hiddenLine = hidden > 0 && `${hidden} of them ${hidden === 1 ? 'is' : 'are'} hidden.`
    if (sessions.length > 0 && going === sessions.length) {
        return { title: 'Close All', message: [`Close all ${going}? ${going === 1 ? 'It leaves' : 'They leave'} this list and ${going === 1 ? 'is' : 'are'} not stopped.`, hiddenLine].filter(Boolean).join(' ') }
    }
    return {
        title: 'Terminate All Terminals',
        message: [
            running && 'Some terminals have running processes.',
            'Are you sure you want to terminate all?',
            hiddenLine,
            ...mayRunOn(sessions).map((line) => `${line}.`),
            going > 0 && `${leaveUnstopped(going)}.`
        ].filter(Boolean).join(' ')
    }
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
export function endSessionPrompt(name: string, below: readonly string[], running: boolean, hiddenBelow = 0, sessions: readonly EndingSession[] = []): EndPrompt | null {
    const ended = sessions.length > below.length ? sessions[0] : undefined
    const runsOn = ended ? runsOnAfterEnd(ended) : null
    const kept = keptProjects(sessions)
    const hiddenLine = hiddenBelow === 0 ? null : hiddenBelow === 1 ? '1 hidden session under it keeps running.' : `${hiddenBelow} hidden sessions under it keep running.`
    if (below.length === 0) {
        if (!running && !kept) return null
        const detail = [runsOn ? `It leaves this list and keeps running ${runsOn}.` : running && (awayHost(ended) ? `It leaves this list and may keep running on ${awayHost(ended)}.` : 'What runs in it is stopped, and it leaves the list.'), hiddenLine, kept].filter(Boolean).join('\n\n')
        return {
            type: 'warning',
            title: runsOn ? 'Close Session' : running ? 'Terminate Session' : 'End Session',
            message: `${runsOn ? 'Close' : 'End'} “${name}”?`,
            ...(detail ? { detail } : {}),
            buttons: ['Cancel', runsOn ? 'Close' : running ? 'Terminate' : 'End Session'],
            defaultId: 1,
            cancelId: 0
        }
    }
    const count = below.length
    const under = sessions.slice(sessions.length - count)
    const end = runsOn ? 'Close' : 'End'
    const all = runsOn && countGoingOn(under) === count ? 'Close All' : 'End All'
    const shown = below.slice(0, END_PROMPT_NAMES).map(entry => `• ${entry}`)
    if (count > END_PROMPT_NAMES) shown.push(`…and ${count - END_PROMPT_NAMES} more`)
    const lines = [
        `${count === 1 ? '1 session sits' : `${count} sessions sit`} under it:`,
        ...shown,
        '',
        `${end} This Only leaves ${count === 1 ? 'it' : 'them'} running.`,
        // End All does not ask again about what runs in them (PR #291 review 3): said here instead
        endAllLine(all, runsOn !== null, under, count)
    ]
    if (runsOn && (running || !ended?.remote?.tmux)) lines.push(`“${name}” leaves this list and keeps running ${runsOn}.`)
    else if (awayHost(ended)) lines.push(`“${name}” may keep running on ${awayHost(ended)}.`)
    else if (running) lines.push('Its running processes will be terminated.')
    // last: «Its» above would be read as the hidden session's
    if (hiddenLine) lines.push(hiddenLine)
    if (kept) lines.push('', kept)
    return {
        type: 'warning',
        title: `${end} Session`,
        message: `${end} “${name}”?`,
        detail: lines.join('\n'),
        buttons: ['Cancel', `${end} This Only`, `${all} ${count + 1}`],
        defaultId: 1,
        cancelId: 0
    }
}

/** What a press of button `response` in `endSessionPrompt`'s dialog means. */
export function endChoice(prompt: EndPrompt, response: number): EndChoice {
    if (response === prompt.cancelId || response < 0 || response >= prompt.buttons.length) return 'cancel'
    return response === 2 && prompt.buttons.length === 3 ? 'all' : 'this'
}
