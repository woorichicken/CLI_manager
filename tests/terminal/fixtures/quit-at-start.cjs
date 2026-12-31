/**
 * Loaded before main (`electron -r`): the app quits by itself, with «Quit, Keep…», at a moment of its sessions' start named
 * by QUIT_AT_START — `asked` when a view asks for its terminal, `ready` when it has it, `typed` right after its start
 * command went in. T1589.
 */
const { app, dialog, ipcMain } = require('electron')
const at = process.env.QUIT_AT_START
let quitting = false
const quit = () => {
    if (quitting) return
    quitting = true
    app.quit()
}
dialog.showMessageBox = async (...args) => {
    const { buttons, cancelId } = args[args.length - 1]
    const index = buttons.findIndex((label) => label.startsWith('Quit, Keep'))
    // the terminal host has none of the sessions yet: called off, and pressed again as a person would
    if (index < 0) setTimeout(() => app.quit(), 20)
    return { response: index < 0 ? cancelId : index, checkboxChecked: false }
}
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) => handle(channel, channel !== 'terminal-create' ? listener : async (...args) => {
    const opening = listener(...args)
    if (at === 'asked') setTimeout(quit, Number(process.env.QUIT_AFTER_MS) || 0)
    const opened = await opening
    if (at === 'ready') quit()
    return opened
})
const on = ipcMain.on.bind(ipcMain)
ipcMain.on = (channel, listener) => on(channel, channel !== 'terminal-input' ? listener : (...args) => {
    listener(...args)
    if (at === 'typed' && args[3] !== undefined) quit()
})
