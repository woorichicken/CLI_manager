import { test, expect } from '@playwright/test'
import { quitCalledOff, quitDialogFor } from '../../src/main/quitDialog'

/** T1587 — what ⌘Q asks (decision 0023): «Quit, Keep N Sessions Running» only when the terminal host would keep some. */

const OLD_BUTTONS = ['Keep Running in Background', 'Terminate All & Quit', 'Cancel']
const NOTHING_KEPT = { answers: true, sessions: 0 }
const PAUSED = 'Until then, phone access, Autocron and the AI Control API stop'

test.describe('T1587 quit dialog', () => {
    test('nothing would be kept: the dialog as it always was', () => {
        const idle = quitDialogFor({ terminals: 2, running: 0, host: NOTHING_KEPT, inApp: 2, messagesHeld: 0 })
        expect(idle).toEqual({
            message: 'There are 2 active terminal(s).',
            detail: 'What would you like to do?',
            buttons: OLD_BUTTONS,
            choices: ['background', 'terminate', 'cancel'],
            defaultId: 0,
            cancelId: 2
        })
        expect(quitDialogFor({ terminals: 3, running: 1, host: NOTHING_KEPT, inApp: 3, messagesHeld: 0 }).message).toBe('1 of 3 terminal(s) have running processes.')
    })

    test('sessions in the host: one more button, second; Enter and Esc do what they did', () => {
        const dialog = quitDialogFor({ terminals: 3, running: 1, host: { answers: true, sessions: 3 }, inApp: 0, messagesHeld: 0 })
        expect(dialog.buttons).toEqual(['Keep Running in Background', 'Quit, Keep 3 Sessions Running', 'Terminate All & Quit', 'Cancel'])
        expect(dialog.choices).toEqual(['background', 'keep-sessions', 'terminate', 'cancel'])
        expect(dialog.choices[dialog.defaultId]).toBe('background')
        expect(dialog.choices[dialog.cancelId]).toBe('cancel')
        expect(dialog.message).toBe('1 of 3 terminal(s) have running processes.')
        expect(dialog.detail).toContain('they go on, and you find them here when you open CLI Manager again.')
        expect(dialog.detail.split('\n'), 'one line, with what stops meanwhile').toHaveLength(1)
        expect(dialog.detail).toContain(PAUSED)
    })

    test('one session', () => {
        const dialog = quitDialogFor({ terminals: 1, running: 0, host: { answers: true, sessions: 1 }, inApp: 0, messagesHeld: 0 })
        expect(dialog.buttons[1]).toBe('Quit, Keep 1 Session Running')
        expect(dialog.detail).toContain('it goes on, and you find it here when')
    })

    test('shells in the app are not in the number, and are said to end', () => {
        const two = quitDialogFor({ terminals: 3, running: 0, host: { answers: true, sessions: 1 }, inApp: 2, messagesHeld: 0 })
        expect(two.buttons[1]).toBe('Quit, Keep 1 Session Running')
        expect(two.detail).toContain('2 other sessions run inside the app itself and end when it quits.')
        const one = quitDialogFor({ terminals: 2, running: 0, host: { answers: true, sessions: 1 }, inApp: 1, messagesHeld: 0 })
        expect(one.detail).toContain('1 other session runs inside the app itself and ends when it quits.')
    })

    test('messages waiting in Chat are said to go with the app', () => {
        const base = { terminals: 1, running: 1, host: { answers: true, sessions: 1 }, inApp: 0 }
        expect(quitDialogFor({ ...base, messagesHeld: 1 }).detail).toContain('1 message in Chat has not been sent. It is lost when the app quits.')
        expect(quitDialogFor({ ...base, messagesHeld: 2 }).detail).toContain('2 messages in Chat have not been sent.')
        expect(quitDialogFor({ ...base, messagesHeld: 0 }).detail).not.toContain('Chat')
        expect(quitDialogFor({ ...base, messagesHeld: 1 }).detail).not.toContain('update')
        expect(quitDialogFor({ ...base, messagesHeld: 1, installAsked: true }).detail).toContain('The update was not installed. Press Install again.')
    })

    test('a host that does not answer: no number that may be wrong, and Terminate is not promised', () => {
        const dialog = quitDialogFor({ terminals: 2, running: 0, host: { answers: false, sessions: 2 }, inApp: 0, messagesHeld: 0 })
        expect(dialog.buttons).toEqual(['Keep Running in Background', 'Quit, Keep Sessions Running', 'Terminate All & Quit', 'Cancel'])
        expect(dialog.detail).toContain('is not answering, so what runs in it now is not known, and Terminate All & Quit may not end it.')
        expect(dialog.detail).toContain(PAUSED)
    })

    test('a host that does not answer and nothing known in it: said all the same', () => {
        const none = quitDialogFor({ terminals: 0, running: 0, host: { answers: false, sessions: 0 }, inApp: 0, messagesHeld: 0 })
        expect(none.message).toBe('The background process that runs your sessions is not answering.')
        expect(none.buttons[1]).toBe('Quit, Keep Sessions Running')
        expect(none.detail).toContain('what runs in it now is not known')
        const appOnly = quitDialogFor({ terminals: 2, running: 0, host: { answers: false, sessions: 0 }, inApp: 2, messagesHeld: 0 })
        expect(appOnly.message).toBe('There are 2 active terminal(s).')
        expect(appOnly.detail).toContain('what runs in it now is not known')
    })

    test('a quit called off says in which session what is not in yet', () => {
        expect(quitCalledOff([{ what: 'message', session: 'build' }, { what: 'start', session: 'agent' }]).detail)
            .toBe('«build»: a message is still on its way.\n«agent»: its start command is not typed yet.\nLook at it, then quit again.')
        expect(quitCalledOff([{ what: 'behind', session: '' }, { what: 'behind', session: 'Mini' }]).detail)
            .toBe('The background process that runs your sessions has not taken in all that was typed.\nThe background process that runs the sessions on Mini has not taken in all that was typed.\nLook at it, then quit again.')
        expect(quitCalledOff([{ what: 'start', session: 'agent' }], true).detail)
            .toBe('«agent»: its start command is not typed yet.\nLook at it, then quit again.\nThe update was not installed. Press Install again.')
        expect(quitCalledOff([{ what: 'host', session: '' }]).detail).toMatch(/^The connection to the background process that runs your sessions was lost/)
    })

    test('a host that changes its code is being updated, not silent', () => {
        const dialog = quitDialogFor({ terminals: 2, running: 0, host: { answers: false, sessions: 2, updating: true }, inApp: 0, messagesHeld: 0 })
        expect(dialog.detail).toContain('is being updated, so what runs in it now is not known, and Terminate All & Quit may not end it.')
        expect(dialog.detail).not.toContain('not answering')
        expect(quitDialogFor({ terminals: 0, running: 0, host: { answers: false, sessions: 0, updating: true }, inApp: 0, messagesHeld: 0 }).message)
            .toBe('The background process that runs your sessions is being updated.')
        expect(quitCalledOff([{ what: 'updating', session: '' }]).detail)
            .toBe('The background process that runs your sessions is still being updated.\nLook at it, then quit again.')
    })
})
