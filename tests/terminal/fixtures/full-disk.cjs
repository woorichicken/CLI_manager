/**
 * Loaded before main (`electron -r`): while the file FULL_DISK_WHILE is there, the app's config.json cannot be written, as on
 * a full disk. conf writes a temporary file beside it first; that is refused.
 */
const fs = require('fs')
const path = require('path')
// conf writes beside the resolved file (/var is a link to /private/var)
const configs = [process.env.CLIMANGER_TEST_USERDATA, fs.realpathSync(process.env.CLIMANGER_TEST_USERDATA)].map((dir) => path.join(dir, 'config.json'))
const openSync = fs.openSync
fs.openSync = function (file, flags, ...rest) {
    if (typeof file === 'string' && flags === 'w' && configs.some((config) => file.startsWith(config)) && fs.existsSync(process.env.FULL_DISK_WHILE)) {
        throw Object.assign(new Error(`ENOSPC: no space left on device, open '${file}'`), { code: 'ENOSPC', errno: -28, syscall: 'open', path: file })
    }
    return openSync.call(this, file, flags, ...rest)
}
