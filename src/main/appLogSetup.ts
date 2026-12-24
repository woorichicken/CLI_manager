import { app, ipcMain, shell } from 'electron'
import { existsSync } from 'fs'
import path from 'path'
import { appLog, errorKind } from './appLog'

export const APP_LOG_FOLDER = 'app-log'

/** Starts the app's log and gives it what this process prints and how its parts end (decision 0039). */
export function startAppLog(enabled: boolean): void {
    appLog.start({ dir: path.join(app.getPath('userData'), APP_LOG_FOLDER), enabled })
    appLog.event('app-start', { version: `v${app.getVersion()}`, pid: process.pid })

    for (const level of ['warn', 'error'] as const) {
        const print = console[level].bind(console)
        const noted = (...args: unknown[]): void => {
            print(...args)
            if (!appLog.on) return
            const here: { stack?: string } = {}
            Error.captureStackTrace(here, noted)
            appLog.console(level, args, here.stack)
        }
        console[level] = noted
    }

    // The monitor only looks: with an `uncaughtException` listener Electron would no longer show its own dialog.
    process.on('uncaughtExceptionMonitor', (error, origin) => {
        appLog.event('uncaught', { origin, ...errorKind(error) })
        appLog.flush()
    })
    // Node's own warning for this names neither the error's code nor its place. With a listener Node prints nothing, so this does.
    process.on('unhandledRejection', (reason) => console.error('[unhandled rejection]', reason))
    process.on('warning', (warning) => appLog.event('warning', { kind: warning.name, ...errorKind(warning) }))
    // No such line before the next app-start: the app was killed, or the Mac went down.
    process.on('exit', (code) => {
        appLog.flush()
        appLog.event('app-exit', { code, pid: process.pid, seconds: process.uptime() })
    })
    app.on('child-process-gone', (_event, { type, reason, exitCode }) =>
        appLog.event('process-gone', { type: type.replace(/ /g, '-'), reason, code: exitCode }))
    app.on('web-contents-created', (_event, contents) => {
        const type = contents.getType()
        contents.on('render-process-gone', (_gone, { reason, exitCode }) =>
            appLog.event('process-gone', { type: `renderer-${type}`, reason, code: exitCode }))
    })

    ipcMain.handle('app-log-open-folder', async (): Promise<boolean> => {
        const { folder } = appLog
        return folder !== null && existsSync(folder) && (await shell.openPath(folder)) === ''
    })
}
