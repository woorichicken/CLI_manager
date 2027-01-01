const path = require('path')
const { app, BrowserWindow, ipcMain } = require('electron')

app.setPath('userData', process.env.COMPONENT_WINDOW_USERDATA)
app.dock?.hide()
app.on('window-all-closed', () => {})
globalThis.__componentCalls = []
ipcMain.handle('component-call', (_, call) => void globalThis.__componentCalls.push(call))
globalThis.__openComponentWindow = () => {
    // a page's `lang` then says how its date and time fields are written, as the Mac's language and clock do in the app
    const win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { enableBlinkFeatures: 'LangAttributeAwareFormControlUI', backgroundThrottling: false, preload: path.join(__dirname, 'component-preload.cjs') } })
    void win.loadFile(process.env.COMPONENT_WINDOW_PAGE)
}
app.whenReady().then(globalThis.__openComponentWindow)
