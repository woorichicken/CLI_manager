import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { QuitApp } from './fixtures/quit-app'

test.describe('T2119 losing the renderer during quit', () => {
    let quit: QuitApp
    const id = 's-quit'

    test.beforeEach(() => {
        quit = new QuitApp()
        quit.use({ HOME: quit.dir, ZDOTDIR: quit.dir })
    })
    test.afterEach(() => quit.dispose())

    test('SIGTERM finishes even when the renderer dies as the window closes', async () => {
        test.skip(process.platform !== 'darwin', 'macOS keeps the app alive after the last window closes')
        quit.use({ CLIMANAGER_TEST_QUIT_DIALOG: '0' })
        await quit.launch([quit.session(id)], false)
        await quit.waitForStarts([id])
        await quit.app.evaluate(({ BrowserWindow }, steps) => {
            const win = BrowserWindow.getAllWindows()[0]
            const note = (event: string): void => process.getBuiltinModule('fs').appendFileSync(steps, event + '\n')
            win.webContents.once('render-process-gone', () => note('gone'))
            win.webContents.once('did-start-loading', () => note('reload'))
            win.once('close', () => win.webContents.forcefullyCrashRenderer())
        }, quit.steps)

        const child = quit.app.process()
        child.kill('SIGTERM')
        await expect.poll(() => quit.readSteps()).toContain('gone')
        await expect.poll(() => quit.countSteps('reload') > 0 || child.exitCode !== null, { timeout: 8_000 }).toBe(true)
        expect(quit.readSteps()).not.toContain('reload')
        expect(child.exitCode).toBe(0)
        expect(quit.starts(id)).toHaveLength(1)
        expect(quit.countSteps('will-quit')).toBe(1)
    })

    test('Cancel leaves the same shell usable after a crash while the dialog is open', async () => {
        await quit.launch([quit.session(id)], false)
        await quit.waitForStarts([id])
        const [shell] = quit.starts(id)
        await quit.set({ hold: true, answer: 'Cancel' })
        await quit.pressQuit()
        await expect.poll(() => quit.asked().length).toBe(1)
        await quit.app.evaluate(({ BrowserWindow }, steps) => {
            const contents = BrowserWindow.getAllWindows()[0].webContents
            const note = (event: string): void => process.getBuiltinModule('fs').appendFileSync(steps, event + '\n')
            contents.once('render-process-gone', () => note('gone'))
            contents.once('did-finish-load', () => note('loaded'))
            contents.forcefullyCrashRenderer()
        }, quit.steps)
        await expect.poll(() => quit.readSteps()).toContain('gone')
        await quit.set({ hold: false })
        await quit.releaseDialog()
        await expect.poll(() => quit.readSteps(), { timeout: 10_000 }).toContain('loaded')

        const answer = path.join(quit.dir, 'answer')
        await expect.poll(async () => {
            await quit.app.evaluate(({ BrowserWindow }, [session, command]) => {
                return BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
                    `window.__termDebug?.ids().includes(${JSON.stringify(session)}) && window.api.writeTerminal(${JSON.stringify(session)}, ${JSON.stringify(command)})`
                )
            }, [id, `echo $$ > '${answer}'\r`])
            return fs.existsSync(answer) && Number(fs.readFileSync(answer, 'utf8'))
        }, { timeout: 10_000 }).toBe(shell)
        expect(quit.starts(id)).toEqual([shell])
        await quit.quit('Terminate All')
    })
})
