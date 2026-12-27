/** Loaded before main (`electron -r`): the commands a window types into a new shell are made QUIT_LATE_COMMANDS_MS later. */
const { ipcMain } = require('electron')
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, run) => handle(channel, channel === 'rewrite-cli-command'
    ? async (...args) => {
        await new Promise((resolve) => setTimeout(resolve, Number(process.env.QUIT_LATE_COMMANDS_MS)))
        return run(...args)
    }
    : run)
