import fs from 'fs'
import path from 'path'

// Shared by the app's client (before it connects or starts a daemon) and the daemon (before it listens).

/** The socket's folder is not ours alone: the client neither connects there nor starts a daemon there. */
export class PtyDaemonEndpointError extends Error {}

/**
 * The socket's folder must be a real directory (not a link), owned by this user, with no access for anyone else —
 * checked before connecting, because the hello carries the token. A relocated folder under the shared temp directory
 * could otherwise be made first by another account, with a listener of its own (cross check G9, Orca
 * daemon-socket-endpoint-path.test.ts). A folder that does not exist yet is fine: startDaemon makes it 0700.
 */
export function checkSocketFolder(socket: string): void {
    const folder = path.dirname(socket)
    let stat: fs.Stats
    try {
        stat = fs.lstatSync(folder)
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
        throw new PtyDaemonEndpointError(`pty daemon socket folder ${folder} cannot be read: ${String(e)}`)
    }
    const uid = typeof process.getuid === 'function' ? process.getuid() : stat.uid
    // Ours, a real folder, and no one else could write in it (0755): nothing can have been planted — private again.
    if (stat.isDirectory() && stat.uid === uid && (stat.mode & 0o022) === 0 && (stat.mode & 0o077) !== 0) {
        try {
            fs.chmodSync(folder, 0o700)
            stat = fs.lstatSync(folder)
        } catch { /* refused below */ }
    }
    if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0) {
        throw new PtyDaemonEndpointError(`pty daemon socket folder ${folder} is not a private directory (it must be this user's, mode 0700)`)
    }
}
