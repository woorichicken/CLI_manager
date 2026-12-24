/**
 * Loaded before main (`electron -r`): keeps the electron-updater the app itself uses as globalThis.__updater
 * and points it at the test's app-update.yml before the app's first check.
 * It is bundled into out/main/index.js, so require('electron-updater') in a test is a second updater that
 * the app never asks (T1007).
 */
const { EventEmitter } = require('events')
const on = EventEmitter.prototype.on
EventEmitter.prototype.on = function (event, listener) {
    if (event === 'update-downloaded' && typeof this.downloadUpdate === 'function') {
        globalThis.__updater = this
        this.updateConfigPath = process.env.T1007_UPDATE_CONFIG
    }
    return on.call(this, event, listener)
}
