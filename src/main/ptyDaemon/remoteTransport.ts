/**
 * How one Mac reaches another Mac's terminal daemon (decision 0024): a child process whose stdin/stdout are the pipe —
 * `ssh <host> <bridge command>` in the app, `sh -c` in tests. No Electron imports.
 */
import { spawn } from 'child_process'
import { Duplex } from 'stream'
import type { PtyDaemonTransport } from './PtyDaemonClient'

/** A child process as a byte pipe. The pipe closes when the child ends; destroying the pipe ends the child. */
export function commandTransport(file: string, args: string[], describe: string, env: NodeJS.ProcessEnv = process.env): PtyDaemonTransport {
    return {
        describe,
        open(): Duplex {
            const child = spawn(file, args, { env, stdio: ['pipe', 'pipe', 'ignore'] })
            const pipe = Duplex.from({ readable: child.stdout, writable: child.stdin })
            child.once('error', (e) => pipe.destroy(e))
            child.once('exit', () => {
                if (!pipe.destroyed) pipe.destroy()
            })
            pipe.once('close', () => {
                if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
            })
            return pipe
        }
    }
}

const PRODUCT_NAME = 'CLI Manager'

function shellQuote(text: string): string {
    return `'${text.replace(/'/g, `'\\''`)}'`
}

/**
 * The command the host's login shell runs: its own CLI Manager's bridge entry, from /Applications or ~/Applications.
 * ssh hands the command to the host's shell as one string.
 */
export function bridgeRemoteCommand(productName = PRODUCT_NAME): string {
    const app = (base: string): string => `${base}/${productName}.app`
    const bridge = `Contents/Resources/app.asar/out/main/ptyDaemonBridge.js`
    return [
        `A=${shellQuote(app('/Applications'))}`,
        `[ -d "$A" ] || A="$HOME/Applications/"${shellQuote(`${productName}.app`)}`,
        `[ -d "$A" ] || { printf '%s\\n' '{"t":"hello","ok":false,"protocol":0,"pid":0,"generation":"","error":"no-app"}'; exit 2; }`,
        `ELECTRON_RUN_AS_NODE=1 exec "$A/Contents/MacOS/"${shellQuote(productName)} "$A/${bridge}" --app-name ${shellQuote(productName)}`
    ].join('; ')
}

/** ssh options for a pipe that must notice a dead network: the same keepalive as 0018's launcher. */
export function sshBridgeTransport(target: string, sshBinary = 'ssh', productName = PRODUCT_NAME): PtyDaemonTransport {
    return commandTransport(
        sshBinary,
        ['-T', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '--', target, bridgeRemoteCommand(productName)],
        target
    )
}
