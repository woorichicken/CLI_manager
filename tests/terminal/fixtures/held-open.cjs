/**
 * Holds open() of a `*.held` pipe (also `*.held.html`) as macOS holds one behind a permission window: the call stays in the kernel until
 * somebody opens the other end. A folder `*.held` is listed only once its pipe `door` opens. Loaded into a process with
 * `--require`, or required by a test for its own.
 */
const fs = require('fs')
const { O_NONBLOCK } = fs.constants
const isHeld = (path) => /\.held(\.\w+)?$/.test(String(path))
const waits = (path, flags) => (isHeld(path) && typeof flags === 'number' ? flags & ~O_NONBLOCK : flags)
// a pipe is no file: what is held here has to pass for the picture or the text it stands for
const asFile = (path, stat) => (isHeld(path) ? Object.assign(stat, { isFile: () => true }) : stat)

const { openSync, statSync } = fs
fs.openSync = (path, flags, mode) => openSync(path, waits(path, flags), mode)
fs.statSync = (path, options) => asFile(path, statSync(path, options))
const { readdirSync, closeSync } = fs
fs.readdirSync = (path, options) => {
    if (isHeld(path)) closeSync(openSync(`${path}/door`, fs.constants.O_RDONLY))
    return readdirSync(path, options)
}
const { open, stat, lstat } = fs.promises
fs.promises.open = (path, flags, mode) => open(path, waits(path, flags), mode)
fs.promises.stat = async (path, options) => asFile(path, await stat(path, options))
fs.promises.lstat = async (path, options) => asFile(path, await lstat(path, options))
