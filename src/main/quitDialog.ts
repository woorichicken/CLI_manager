export type QuitChoice = 'keep-sessions' | 'background' | 'terminate' | 'cancel'

export interface QuitDialogInput {
    terminals: number
    running: number
    daemonOwned: number
    appOwned: number
    keepsDaemonPtys: boolean
}

export interface QuitDialog {
    message: string
    detail: string
    buttons: string[]
    choices: QuitChoice[]
    defaultId: number
    cancelId: number
}

const KEEP_LINE = 'They keep running in the background until you open CLI Manager again.'
const PAUSED_LINE =
    'Phone access, Autocron and the AI Control API stop until then — Keep Running in Background keeps them running.'
const END_LATER_LINE =
    'To end them later, open CLI Manager and choose Terminate All & Quit, or turn off Keep Sessions Across Restarts in Settings › Terminal and end them there.'

function sessions(n: number): string {
    return n === 1 ? '1 Session' : `${n} Sessions`
}

function appShellsLine(n: number): string {
    return n === 1
        ? '1 other session runs inside the app itself and ends when it quits.'
        : `${n} other sessions run inside the app itself and end when it quits.`
}

export function quitDialogFor(input: QuitDialogInput): QuitDialog {
    const message = input.running > 0
        ? `${input.running} of ${input.terminals} terminal(s) have running processes.`
        : `There are ${input.terminals} active terminal(s).`
    if (!input.keepsDaemonPtys || input.daemonOwned === 0) {
        return {
            message,
            detail: 'What would you like to do?',
            buttons: ['Keep Running in Background', 'Terminate All & Quit', 'Cancel'],
            choices: ['background', 'terminate', 'cancel'],
            defaultId: 0,
            cancelId: 2
        }
    }
    const keep = `Quit, Keep ${sessions(input.daemonOwned)} Running`
    const detail = [`${keep}: ${KEEP_LINE} ${PAUSED_LINE}`]
    if (input.appOwned > 0) detail.push(appShellsLine(input.appOwned))
    detail.push(END_LATER_LINE)
    return {
        message,
        detail: detail.join('\n\n'),
        buttons: ['Keep Running in Background', keep, 'Terminate All & Quit', 'Cancel'],
        choices: ['background', 'keep-sessions', 'terminate', 'cancel'],
        defaultId: 0,
        cancelId: 3
    }
}
