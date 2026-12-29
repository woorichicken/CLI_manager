import type { ElectronApplication, Page } from '@playwright/test'
import type { YourTurnMarks } from '../../../src/shared/yourTurn'

interface MainMarks {
    __yourTurn: { kept: { marks: YourTurnMarks }; note(changes: object[]): void }
}

export const readYourTurn = (page: Page): Promise<YourTurnMarks> => page.evaluate(() => window.api.getYourTurn())

/** Session states as main's status reader finds them: noted there and sent to the windows. */
export const tellStates = (app: ElectronApplication, changes: object[]): Promise<void> =>
    app.evaluate(({ BrowserWindow }, changes) => {
        ;(globalThis as unknown as MainMarks).__yourTurn.note(changes)
        for (const window of BrowserWindow.getAllWindows()) window.webContents.send('session-screen-status', { enabled: true, running: true, reset: false, changes })
    }, changes)

/** A session's turn ends unseen. */
export const endTurn = (app: ElectronApplication, sessionId: string, unseenSince: number): Promise<void> => tellStates(app, [{ sessionId, state: 'done', unseenSince }])

/** A turn that ended a moment ago: main has it, the windows have not heard. */
export const endTurnUnheard = (app: ElectronApplication, sessionId: string, at: number): Promise<void> =>
    app.evaluate((_electron, [id, ended]) => {
        const store = (globalThis as unknown as MainMarks).__yourTurn
        store.kept = { ...store.kept, marks: { ...store.kept.marks, [id]: { at: ended } } }
    }, [sessionId, at] as const)
