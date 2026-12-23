import fs from 'fs'
import os from 'os'
import path from 'path'

/** The app's own folder for the group. */
export const groupDir = (): string => path.join(process.env.CLIMANAGER_HOME ?? path.join(os.homedir(), '.climanager'), 'group')

/** Written beside and renamed: another Mac may be reading it over ssh. */
export function writePrivate(file: string, text: string, mode = 0o600): void {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    try {
        if (fs.readFileSync(file, 'utf8') === text && (fs.statSync(file).mode & 0o777) === mode) return
    } catch {
        // not there yet
    }
    const temp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temp, text, { mode })
    fs.chmodSync(temp, mode)
    fs.renameSync(temp, file)
}

/**
 * ssh's kept connections live in a folder with a name anyone can guess: one that is a link, or another user's, would hand
 * them this Mac's connections.
 */
export function privateFolder(dir: string): string {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const stat = fs.lstatSync(dir)
    if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) throw new Error(`${dir} is not this user's own folder`)
    if ((stat.mode & 0o077) !== 0) fs.chmodSync(dir, 0o700)
    return dir
}
