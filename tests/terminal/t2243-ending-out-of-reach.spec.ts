import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'
import { wholeApp } from './fixtures/whole-app'

/** T2243 in the app's own window: the question follows the host's connection as it stands when Delete or Terminate All is pressed. */

interface Box { message: string; detail?: string }
interface Page { boxes: Box[]; connection: (change: object) => void }

test('T2243 the question before ending follows the connection of the session\'s host', async () => {
    const view = await openComponentPage(wholeApp({
        workspaces: `[workspace('w', 'Work', [session('far', { remote: { host: 'server', tmux: { socket: 'climanager', name: 'clim-far' } } }), session('here')])]`,
        own: `{
            getRemoteSessionStates: async () => ({ far: { state: 'connected', since: 1 } }),
            onRemoteSessionState: (listener) => { window.connection = listener; return () => {} },
            hasRunningProcess: async () => true,
            showMessageBox: async (box) => { (window.boxes ??= []).push(box); return { response: 0 } }
        }`
    }), { appStyles: true })
    try {
        view.page.setDefaultTimeout(5_000)
        const boxes = (): Promise<Box[]> => view.page.evaluate(() => (window as unknown as Page).boxes ?? [])
        const connection = (state: string): Promise<void> => view.page.evaluate((now) => (window as unknown as Page).connection({ sessionId: 'far', info: { state: now, since: 2 } }), state)
        const asked = async (press: () => Promise<void>): Promise<Box> => {
            const before = (await boxes()).length
            await press()
            await expect.poll(async () => (await boxes()).length).toBe(before + 1)
            return (await boxes())[before]
        }
        const remove = (id: string) => async (): Promise<void> => {
            const row = view.page.locator(`[data-session-item="${id}"]`).first()
            await row.hover()
            await row.getByTitle('Delete session').click()
        }
        const terminateAll = async (): Promise<void> => {
            await view.page.locator('[data-workspace-item="w"]').click({ button: 'right', position: { x: 20, y: 10 } })
            await view.page.getByRole('button', { name: /^Terminate All/ }).click()
        }
        const stopped = 'What runs in it is stopped, and it leaves the list.'
        const all = 'Some terminals have running processes. Are you sure you want to terminate all?'
        await view.page.waitForFunction(() => 'connection' in window)
        expect((await asked(remove('far'))).detail).toBe(stopped)
        expect((await asked(terminateAll)).message).toBe(all)
        for (const state of ['waiting', 'failing', 'connecting']) {
            await connection(state)
            expect.soft((await asked(remove('far'))).detail).toBe('It leaves this list and may keep running on server.')
            expect.soft((await asked(terminateAll)).message).toBe(`${all} 1 of them may keep running on server.`)
            expect((await asked(remove('here'))).detail).toBe(stopped)
        }
        await connection('connected')
        expect((await asked(remove('far'))).detail).toBe(stopped)
    } finally {
        await view.close()
    }
})
