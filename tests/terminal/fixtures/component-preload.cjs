const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('toMain', (...call) => ipcRenderer.invoke('component-call', call))
