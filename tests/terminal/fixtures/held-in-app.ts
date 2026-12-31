import type { ElectronApplication } from '@playwright/test'
import * as path from 'path'

export const HELD = path.join(__dirname, 'held-open.cjs')

/** The helpers the app starts from now on hold `*.held` pipes (held-open.cjs). */
export const holdInHelpers = (app: ElectronApplication): Promise<void> => app.evaluate((_electron, held) => {
    const processes = process.getBuiltinModule('child_process')
    const { spawn } = processes
    processes.spawn = ((file: string, args: string[], options: object) =>
        spawn(file, args[0] === '-e' || args[0]?.endsWith('folderHelper.js') ? ['--require', held, ...args] : args, options)) as typeof spawn
}, HELD)
