export type QuitChoice = 'background' | 'keep-sessions' | 'terminate' | 'cancel'

export interface QuitDialogInput {
    terminals: number
    /** Terminals with a program running in them. */
    running: number
    /** What the terminal host would keep. `answers: false`: it is there and said nothing, so `sessions` is what this app last knew. `updating`: it changes its code. */
    host: { answers: boolean; sessions: number; updating?: boolean }
    /** Sessions whose shell is the app's own child: any quit ends them. */
    inApp: number
    /** Messages in Chat that wait for an agent's turn to end, or did not go. */
    messagesHeld: number
    /** Install was pressed while the quit waited, and this asks again. */
    installAsked?: boolean
}

export interface QuitDialog {
    message: string
    detail: string
    buttons: string[]
    choices: QuitChoice[]
    defaultId: number
    cancelId: number
}

const NOT_INSTALLED_LINE = 'The update was not installed. Press Install again.'
const PAUSED_LINE =
    'Until then, phone access, Autocron and the AI Control API stop — Keep Running in Background keeps them on.'

export function quitDialogFor({ terminals, running, host, inApp, messagesHeld, installAsked }: QuitDialogInput): QuitDialog {
    const silent = `The background process that runs your sessions is ${host.updating ? 'being updated' : 'not answering'}`
    const message = terminals === 0
        ? `${silent}.`
        : running > 0
        ? `${running} of ${terminals} terminal(s) have running processes.`
        : `There are ${terminals} active terminal(s).`
    if (host.answers && host.sessions === 0) {
        return {
            message,
            detail: 'What would you like to do?',
            buttons: ['Keep Running in Background', 'Terminate All & Quit', 'Cancel'],
            choices: ['background', 'terminate', 'cancel'],
            defaultId: 0,
            cancelId: 2
        }
    }
    const one = host.sessions === 1
    const kept = host.answers ? `${host.sessions} ${one ? 'Session' : 'Sessions'}` : 'Sessions'
    const keep = `Quit, Keep ${kept} Running`
    const detail = [`${keep}: ${host.answers && one ? 'it goes' : 'they go'} on, and you find ${host.answers && one ? 'it' : 'them'} here when you open CLI Manager again. ${PAUSED_LINE}`]
    if (inApp > 0) {
        detail.push(inApp === 1
            ? '1 other session runs inside the app itself and ends when it quits.'
            : `${inApp} other sessions run inside the app itself and end when it quits.`)
    }
    if (messagesHeld > 0) {
        detail.push(messagesHeld === 1
            ? '1 message in Chat has not been sent. It is lost when the app quits.'
            : `${messagesHeld} messages in Chat have not been sent. They are lost when the app quits.`)
    }
    if (installAsked) detail.push(NOT_INSTALLED_LINE)
    if (!host.answers) {
        detail.push(`${silent}, so what runs in it now is not known, and Terminate All & Quit may not end it.`)
    }
    return {
        message,
        detail: detail.join('\n\n'),
        buttons: ['Keep Running in Background', keep, 'Terminate All & Quit', 'Cancel'],
        choices: ['background', 'keep-sessions', 'terminate', 'cancel'],
        defaultId: 0,
        cancelId: 3
    }
}

export interface NotInYet {
    what: 'message' | 'typed' | 'start' | 'host' | 'behind' | 'updating' | 'not-ended'
    /** For `behind`: the other Mac's name, '' for this one. */
    session: string
}

const NOT_IN: Record<NotInYet['what'], (session: string) => string> = {
    message: (session) => `«${session}»: a message is still on its way.`,
    typed: (session) => `«${session}»: what was typed has not all gone in.`,
    start: (session) => `«${session}»: its start command is not typed yet.`,
    behind: (mac) => `The background process that runs ${mac ? `the sessions on ${mac}` : 'your sessions'} has not taken in all that was typed.`,
    updating: () => 'The background process that runs your sessions is still being updated.',
    'not-ended': () => 'The background process that runs your sessions is still being updated, so Terminate All & Quit may not end it.',
    host: () => 'The connection to the background process that runs your sessions was lost, so whether the last words went in is not known.'
}

/** The app did not quit: this is not in yet, and would be lost. */
export function quitCalledOff(left: NotInYet[], installAsked = false): { message: string; detail: string; buttons: string[] } {
    return {
        message: 'CLI Manager did not quit',
        detail: [...left.map(({ what, session }) => NOT_IN[what](session)), 'Look at it, then quit again.', ...(installAsked ? [NOT_INSTALLED_LINE] : [])].join('\n'),
        buttons: ['OK']
    }
}
