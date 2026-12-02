import { spawn } from 'child_process'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import type { RemoteTarget } from '../shared/remoteSession'
import { isValidRemoteHost, remoteKillCommand, remoteLauncherScript, shQuote, sshConfigHosts } from '../shared/remoteSession'

/** How long the kill on a session's end may take before ssh gives up (it runs in the background). */
const KILL_CONNECT_TIMEOUT_SECONDS = 5

export interface RemoteSessionsOptions {
    /** Folder for the launcher scripts. Defaults to `$CLIMANAGER_HOME/remote` (or ~/.climanager/remote). */
    dir?: string
    /** The ssh program. Tests point it at a fake one; the app uses `ssh` from PATH. */
    sshBinary?: string
    /** The person's ssh config, read for the host list. Defaults to ~/.ssh/config. */
    sshConfigPath?: string
}

/**
 * Remote sessions on the main side (decision 0017): the launcher script each terminal runs, the
 * remote tmux session stopped when a session is ended on purpose, and the host list for the picker.
 * A dropped connection or the app quitting stops nothing on the host — that is the point of tmux.
 */
export class RemoteSessions {
    private readonly dir: string
    private readonly ssh: string
    private readonly sshConfigPath: string

    constructor(options: RemoteSessionsOptions = {}) {
        this.dir = options.dir ?? join(process.env.CLIMANAGER_HOME ?? join(homedir(), '.climanager'), 'remote')
        this.ssh = options.sshBinary ?? 'ssh'
        this.sshConfigPath = options.sshConfigPath ?? join(homedir(), '.ssh', 'config')
    }

    /**
     * Writes the session's launcher (0700 folder, 0700 file) and returns the line to type into its
     * fresh shell. `exec` replaces that shell, so when the launcher ends the terminal ends with it.
     */
    launchCommand(sessionId: string, target: RemoteTarget): string {
        // The target was checked when it was stored, but config.json can be edited by hand.
        if (!isValidRemoteHost(target.host)) throw new Error('Not a valid ssh host')
        mkdirSync(this.dir, { recursive: true, mode: 0o700 })
        chmodSync(this.dir, 0o700)
        const path = this.scriptPath(sessionId)
        const script = remoteLauncherScript(target, sessionId, this.ssh)
        writeFileSync(path, script, { mode: 0o700 })
        chmodSync(path, 0o700)
        return `exec /bin/sh ${shQuote(path)}`
    }

    /**
     * The session was ended (sidebar, tab, the API, the phone, its workspace removed): stop its tmux
     * session on the host in the background, and drop the launcher. Never waits and never throws —
     * an unreachable host leaves the remote session running, which is what a drop would do anyway.
     */
    end(sessionId: string, target: RemoteTarget): void {
        rmSync(this.scriptPath(sessionId), { force: true })
        if (!isValidRemoteHost(target.host)) return
        try {
            const child = spawn(this.ssh, [
                '-o', 'BatchMode=yes',
                '-o', `ConnectTimeout=${KILL_CONNECT_TIMEOUT_SECONDS}`,
                target.host,
                remoteKillCommand(sessionId)
            ], { stdio: 'ignore', detached: true })
            child.on('error', (error) => console.warn('[remote] could not stop the session on', target.host, error.message))
            child.unref()
        } catch (error) {
            console.warn('[remote] could not stop the session on', target.host, error)
        }
    }

    /** Host aliases from the person's ssh config, for the New session picker. Empty when there is none. */
    hosts(): string[] {
        try {
            return sshConfigHosts(readFileSync(this.sshConfigPath, 'utf8'))
        } catch {
            return []
        }
    }

    private scriptPath(sessionId: string): string {
        return join(this.dir, `${sessionId.replace(/[^0-9a-zA-Z-]/g, '')}.sh`)
    }
}
