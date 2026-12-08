import { test, expect } from '@playwright/test'
import { quitDialogFor } from '../../src/main/quitDialog'

/**
 * T420 (unit) — what ⌘Q asks (decision 0023). With «Keep Sessions Across Restarts» on and at least one pty in the
 * terminal host, «Quit, Keep N Sessions Running» joins the dialog after the default «Keep Running in Background» (the
 * person, 12-08: quitting also stops phone access, Autocron and the AI Control API); otherwise the dialog is the one before.
 * The count is the host's ptys only — shells inside the app end either way and are named on their own line.
 */

const OLD_BUTTONS = ['Keep Running in Background', 'Terminate All & Quit', 'Cancel']

test.describe('T420 quit dialog', () => {
    test('switch off: the dialog before, whatever the host still runs', () => {
        const d = quitDialogFor({ terminals: 3, running: 1, daemonOwned: 2, appOwned: 1, keepsDaemonPtys: false })
        expect(d.buttons).toEqual(OLD_BUTTONS)
        expect(d.choices).toEqual(['background', 'terminate', 'cancel'])
        expect(d.defaultId).toBe(0)
        expect(d.cancelId).toBe(2)
        expect(d.message).toBe('1 of 3 terminal(s) have running processes.')
        expect(d.detail).toBe('What would you like to do?')
    })

    test('switch on but nothing in the host: the dialog before', () => {
        const on = quitDialogFor({ terminals: 2, running: 0, daemonOwned: 0, appOwned: 2, keepsDaemonPtys: true })
        const off = quitDialogFor({ terminals: 2, running: 0, daemonOwned: 0, appOwned: 2, keepsDaemonPtys: false })
        expect(on).toEqual(off)
        expect(on.message).toBe('There are 2 active terminal(s).')
    })

    test('switch on with sessions in the host: «Keep Running in Background» stays first and default, «Quit, Keep N Sessions Running» second', () => {
        const d = quitDialogFor({ terminals: 2, running: 1, daemonOwned: 2, appOwned: 0, keepsDaemonPtys: true })
        expect(d.buttons).toEqual(['Keep Running in Background', 'Quit, Keep 2 Sessions Running', 'Terminate All & Quit', 'Cancel'])
        expect(d.choices).toEqual(['background', 'keep-sessions', 'terminate', 'cancel'])
        expect(d.buttons[d.defaultId]).toBe('Keep Running in Background')
        expect(d.defaultId).toBe(0)
        expect(d.cancelId).toBe(3)
        expect(d.buttons[d.cancelId]).toBe('Cancel')
        expect(d.message).toBe('1 of 2 terminal(s) have running processes.')
        expect(d.detail).toContain('They keep running in the background until you open CLI Manager again.')
        expect(d.detail, 'what quitting stops besides the window').toContain('Phone access, Autocron and the AI Control API stop until then')
        expect(d.detail).toContain('Keep Running in Background keeps them running')
        expect(d.detail).toContain('Terminate All & Quit')
        expect(d.detail).toContain('Settings › Terminal')
        expect(d.detail).not.toMatch(/inside the app/)
    })

    test('one session reads singular', () => {
        const d = quitDialogFor({ terminals: 1, running: 0, daemonOwned: 1, appOwned: 0, keepsDaemonPtys: true })
        expect(d.buttons[1]).toBe('Quit, Keep 1 Session Running')
    })

    test('mixed owners: N counts the host only, the app\'s shells get their own line', () => {
        const one = quitDialogFor({ terminals: 3, running: 0, daemonOwned: 1, appOwned: 2, keepsDaemonPtys: true })
        expect(one.buttons[1]).toBe('Quit, Keep 1 Session Running')
        expect(one.detail).toContain('Phone access, Autocron and the AI Control API stop until then')
        expect(one.detail).toContain('2 other sessions run inside the app itself and end when it quits.')
        const single = quitDialogFor({ terminals: 2, running: 0, daemonOwned: 1, appOwned: 1, keepsDaemonPtys: true })
        expect(single.detail).toContain('1 other session runs inside the app itself and ends when it quits.')
    })
})
