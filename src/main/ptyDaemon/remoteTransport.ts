/**
 * How one Mac reaches another Mac's terminal daemon (decision 0024): a child process whose stdin/stdout are the pipe —
 * `ssh <host> <bridge command>` in the app, `sh -c` in tests. No Electron imports.
 */
import { groupSshArgs } from '../group/groupFiles'
import { spawn } from 'child_process'
import { homedir, userInfo } from 'os'
import { Duplex } from 'stream'
import type { PtyDaemonTransport } from './PtyDaemonClient'
import { oldDaemonWords, type HostRefusal } from '../../shared/hostCatalog'
import { maskSecretLines } from '../maskSecrets'

/** How much of the child's stderr is kept: its last lines say why ssh gave up. */
const STDERR_TAIL_BYTES = 4_096
/** How long the child's last words are waited for once its output ended: an ssh kept for reuse (ControlPersist) holds stderr open. */
const LAST_WORDS_MS = 250

/** The last non-empty line of a child's stderr, one line, printable — the reason a pipe ended. */
export function lastStderrLine(text: string): string {
    const line = text.split(/\r?\n/).map((l) => l.replace(/[^\x20-\x7e]/g, '').trim()).filter(Boolean).pop() ?? ''
    return line.slice(0, 200)
}

/**
 * A child process as a byte pipe. The pipe closes when the child ends; destroying the pipe ends the child. When the
 * child ends with an error and said why on stderr (ssh: «Permission denied (publickey)», «Operation timed out»), the
 * pipe ends with that line as its error.
 */
export function commandTransport(file: string, args: string[], describe: string, env: NodeJS.ProcessEnv = process.env): PtyDaemonTransport {
    return {
        describe,
        open(): Duplex {
            const child = spawn(file, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
            // Not Duplex.from: it closes when stdout ends, often before the child's last stderr line was read.
            const pipe = new Duplex({
                read: () => void child.stdout.resume(),
                write: (chunk, _encoding, done) => void child.stdin.write(chunk, (error) => {
                    // told once the pipe closed: told now, it would end the pipe before the child's last words
                    if (error && !pipe.closed) pipe.once('close', () => done(error))
                    else done(error)
                }),
                final: (done) => void child.stdin.end(() => done())
            })
            child.stdout.on('data', (chunk: Buffer) => {
                if (!pipe.push(chunk)) child.stdout.pause()
            })
            // a write to a child that is gone; its end is told by `close`
            child.stdin.on('error', () => undefined)
            let stderr = ''
            child.stderr.setEncoding('utf8')
            child.stderr.on('data', (chunk: string) => {
                stderr = (stderr + chunk).slice(-STDERR_TAIL_BYTES)
            })
            child.once('error', (e) => pipe.destroy(e))
            const finish = (): void => {
                clearTimeout(lastWords)
                if (pipe.destroyed || pipe.readableEnded) return
                const why = lastStderrLine(stderr)
                if (child.exitCode !== 0 && why) pipe.destroy(new Error(`ssh: ${why}`))
                else pipe.push(null)
            }
            let lastWords: NodeJS.Timeout | undefined
            child.stdout.once('end', () => { lastWords = setTimeout(finish, LAST_WORDS_MS) })
            child.once('close', finish)
            // everything printed was read: closed, whatever is still to be written to a child that is gone
            pipe.once('end', () => pipe.destroy())
            pipe.once('close', () => {
                clearTimeout(lastWords)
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

/** Shell lines that set `A` to this product's app on the host (/Applications, then ~/Applications), or leave it unset-ish. */
export function locateAppShell(productName = PRODUCT_NAME): string {
    return `A=${shellQuote(`/Applications/${productName}.app`)}; [ -d "$A" ] || A="$HOME/Applications/"${shellQuote(`${productName}.app`)}`
}

const BRIDGE_ENTRY = 'Contents/Resources/app.asar/out/main/ptyDaemonBridge.js'

/** Runs the app's bridge entry found by `locateAppShell` (plain Node), with `extra` arguments. */
export function bridgeExecShell(productName = PRODUCT_NAME, extra = ''): string {
    return `ELECTRON_RUN_AS_NODE=1 exec "$A/Contents/MacOS/"${shellQuote(productName)} "$A/${BRIDGE_ENTRY}" --app-name ${shellQuote(productName)}${extra ? ` ${extra}` : ''}`
}

/**
 * The command the host's login shell runs: its own CLI Manager's bridge entry, from /Applications or ~/Applications.
 * ssh hands the command to the host's shell as one string.
 */
export function bridgeRemoteCommand(productName = PRODUCT_NAME): string {
    return [
        locateAppShell(productName),
        `[ -d "$A" ] || { printf '%s\\n' '{"t":"hello","ok":false,"protocol":0,"pid":0,"generation":"","error":"no-app"}'; exit 2; }`,
        bridgeExecShell(productName)
    ].join('; ')
}

/** ssh options for a pipe that must notice a dead network: the same keepalive as 0018's launcher. */
export function sshBridgeTransport(target: string, sshBinary = 'ssh', productName = PRODUCT_NAME): PtyDaemonTransport {
    return commandTransport(
        sshBinary,
        [...groupSshArgs(target), '-T', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '--', target, bridgeRemoteCommand(productName)],
        target
    )
}

/** ssh's own words, with home folders, account names and secret-shaped text masked — before they reach a screen. */
export function maskSshLine(line: string): string {
    let username: string | undefined
    try { username = userInfo().username } catch { username = undefined }
    return maskSecretLines([line], { homeDir: homedir(), username, joinLines: false }).lines[0] ?? ''
}

/** ssh's last stderr line, when the pipe ended with one (`ssh: …` — commandTransport). */
function sshReason(text: string): string {
    const match = /^ssh: (.+)$/.exec(text)
    return match ? ` (${maskSshLine(match[1]).replace(/[\r\n\x1b]/g, ' ').slice(0, 160)})` : ''
}

/** What a bridge's refusal means for the host's own sessions, or null when `text` is not one. */
export function hostRefusalOf(text: string | null): HostRefusal | null {
    const word = /pty daemon refused: ([a-z-]+)/.exec(text ?? '')?.[1]
    if (word === 'no-daemon' || word === 'no-app') return word
    // the bridge is the host's app on disk: a daemon it does not speak with was started by an earlier one
    if (word === 'daemon-too-old' || word === 'protocol') return 'daemon-too-old'
    return word ? 'refused' : null
}

const withoutLastStop = (words: string): string => words.replace(/\.$/, '')

/** Why a remote daemon session did not start — the bridge's refusals, in the words the person can act on. */
export function remoteDaemonRefusal(error: unknown, target: string): string {
    const text = String((error as Error)?.message ?? error)
    const oldDaemon = oldDaemonWords(target)
    return text.startsWith('ssh: ')
        ? `could not reach ${target}${sshReason(text)}`
        : /no-app/.test(text)
          ? `CLI Manager is not installed on ${target}`
          : /no-daemon/.test(text)
            ? `CLI Manager on ${target} is not running, or «Sessions from other Macs» is off there`
            : /daemon-too-old|protocol/.test(text)
              ? withoutLastStop(`${oldDaemon.why} ${oldDaemon.fix}`)
              : `could not reach ${target}`
}

export function remoteDaemonRefusalLine(error: unknown, target: string): string {
    return `\r\n\x1b[2m[Not started — ${remoteDaemonRefusal(error, target)}. Press Enter to try again.]\x1b[0m\r\n`
}
