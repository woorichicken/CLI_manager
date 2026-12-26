/**
 * The bridge another Mac runs on this Mac over ssh (decision 0024): `ssh <host> <bridge>` — stdin and stdout become a
 * connection to this Mac's terminal daemon, as if the other Mac's client were local. Plain Node (ELECTRON_RUN_AS_NODE).
 *
 * - It never starts a daemon: a process started over ssh is outside the person's GUI session and cannot reach the
 *   keychain, so a Claude started under it would not be logged in. The host's app starts the daemon; without one the
 *   bridge answers a refused hello (`no-daemon`).
 * - It says hello with this Mac's token: the client sends none, and the token never leaves this Mac.
 * - It refuses a daemon that lacks the features remote use needs (`daemon-too-old`).
 * - A `spawn` runs in this Mac's environment: the login shell when the client names none, this Mac's HOME, and from the
 *   client only the terminal and locale variables — nothing of the other Mac's environment, secrets included.
 *
 * Arguments: `--app-name <name>` (userData = ~/Library/Application Support/<name>) or `--user-data <dir>`.
 */
import net from 'net'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ptyDaemonPaths } from './PtyDaemonClient'
import { checkSocketFolder } from './socketFolder'
import {
    type ClientMessage,
    type DaemonMessage,
    PTY_DAEMON_REMOTE_FEATURES,
    PTY_DAEMON_MAX_LINE_BYTES,
    PTY_DAEMON_PROTOCOL,
    cleanSessionMeta,
    takeLines
} from './protocol'

/** The only variables a client's spawn may bring across. */
const CLIENT_ENV_KEYS = new Set(['TERM', 'COLORTERM', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'CLIMANAGER_SESSION_ID'])
/** The bridge's own variables, not a shell's. */
const BRIDGE_ENV_DROP = ['ELECTRON_RUN_AS_NODE', 'CLIMANAGER_PTY_DAEMON_DIR', 'CLIMANAGER_PTY_DAEMON_SOCKET']

export function bridgeUserData(argv: string[], home = os.homedir()): string | null {
    const at = (flag: string): string | null => {
        const i = argv.indexOf(flag)
        return i >= 0 && typeof argv[i + 1] === 'string' && argv[i + 1] ? argv[i + 1] : null
    }
    const dir = at('--user-data')
    if (dir) return dir
    const name = at('--app-name')
    if (name && !name.includes('/') && name !== '..') return path.join(home, 'Library', 'Application Support', name)
    return null
}

/** A client's spawn, rewritten to run on this Mac. */
export function hostSpawn(m: Extract<ClientMessage, { t: 'spawn' }>, hostEnv: NodeJS.ProcessEnv, home = os.homedir()): Extract<ClientMessage, { t: 'spawn' }> {
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(hostEnv)) if (typeof value === 'string' && !BRIDGE_ENV_DROP.includes(key)) env[key] = value
    for (const [key, value] of Object.entries(m.env ?? {})) if (CLIENT_ENV_KEYS.has(key) && typeof value === 'string') env[key] = value
    env.HOME = home
    const loginShell = env.SHELL || '/bin/zsh'
    const file = m.file || loginShell
    const args = m.file ? m.args : ['-l']
    const cwd = !m.cwd || m.cwd === '~' ? home : m.cwd.startsWith('~/') ? path.join(home, m.cwd.slice(2)) : m.cwd
    const meta = cleanSessionMeta(m.meta)
    return { ...m, file, args, cwd, env, ...(meta ? { meta } : {}) }
}

/** `--probe` (Settings' Check): greet the daemon as another Mac would, print one word, end. */
const PROBE_FLAG = '--probe'
/** A probe gives up on a daemon that does not answer within this. */
const PROBE_TIMEOUT_MS = 5_000

/** The words a probe prints: `ok`, or the refusal another Mac's session would get. */
export type BridgeProbeResult = 'ok' | 'no-daemon' | 'daemon-too-old' | 'refused' | 'no-answer'

/**
 * How long the last output may take to reach a slow reader once the daemon is gone. As long as the daemon keeps a
 * terminal waiting for a stalled one (decision 0023); then the bridge ends whether it was taken or not.
 */
const LAST_OUTPUT_MS = 60_000

/** Ends once everything written so far was taken — or the reader is gone, which fails the write. */
function endAfterLastOutput(): void {
    setTimeout(() => process.exit(0), LAST_OUTPUT_MS)
    process.stdout.write('', () => process.exit(0))
}

let probing = false
let refused = false
let logPath: string | null = null

/** One line in this Mac's daemon.log — only when its folder is there; a bridge never makes it. */
function note(message: string): void {
    if (!logPath || !fs.existsSync(path.dirname(logPath))) return
    try {
        fs.appendFileSync(logPath, `[${new Date().toISOString()}] bridge: ${message}\n`, { mode: 0o600 })
    } catch { /* the log is for a person looking later; it must not stop the bridge */ }
}

function refuse(error: string): void {
    if (refused) return
    refused = true
    note(`${probing ? 'probe' : 'another Mac'} refused: ${error}`)
    if (probing) {
        process.stdout.write(`${error}\n`, () => process.exit(0))
        return
    }
    const hello: DaemonMessage = { t: 'hello', ok: false, protocol: PTY_DAEMON_PROTOCOL, pid: 0, generation: '', error }
    process.stdout.write(JSON.stringify(hello) + '\n', () => process.exit(2))
}

function main(): void {
    const argv = process.argv.slice(2)
    probing = argv.includes(PROBE_FLAG)
    const userData = bridgeUserData(argv)
    if (!userData) return refuse('no-app')
    const paths = ptyDaemonPaths(userData)
    logPath = paths.log
    let token = ''
    try {
        checkSocketFolder(paths.socket)
        token = fs.readFileSync(paths.token, 'utf8').trim()
    } catch {
        return refuse('no-daemon')
    }
    if (!token || !fs.existsSync(paths.socket)) return refuse('no-daemon')

    const daemon = net.connect(paths.socket)
    daemon.on('error', () => {
        // once greeted, `close` follows and ends the bridge
        if (!greeted) refuse('no-daemon')
    })
    daemon.setEncoding('utf8')
    process.stdin.setEncoding('utf8')

    let helloSeen = false
    let greeted = false
    let fromDaemon = ''
    daemon.on('data', (chunk: string) => {
        if (greeted) {
            process.stdout.write(chunk)
            return
        }
        fromDaemon += chunk
        const newline = fromDaemon.indexOf('\n')
        if (newline < 0) return
        const first = fromDaemon.slice(0, newline)
        const rest = fromDaemon.slice(newline + 1)
        fromDaemon = ''
        let hello: DaemonMessage | null = null
        try {
            hello = JSON.parse(first) as DaemonMessage
        } catch { /* not a hello */ }
        if (!hello || hello.t !== 'hello' || !hello.ok) return refuse(hello && hello.t === 'hello' ? hello.error ?? 'refused' : 'refused')
        const features = hello.features ?? []
        if (!PTY_DAEMON_REMOTE_FEATURES.every((f) => features.includes(f))) return refuse('daemon-too-old')
        greeted = true
        if (probing) {
            note('probe ok')
            process.stdout.write('ok\n', () => {
                daemon.destroy()
                process.exit(0)
            })
            return
        }
        process.stdout.write(first + '\n' + rest)
    })
    daemon.on('close', () => {
        if (!probing) endAfterLastOutput()
        else if (!greeted) refuse('refused')
    })
    if (probing) {
        setTimeout(() => refuse('no-answer'), PROBE_TIMEOUT_MS).unref()
        daemon.write(JSON.stringify({ t: 'hello', token, protocol: PTY_DAEMON_PROTOCOL, peer: 'remote' } satisfies ClientMessage) + '\n')
        return
    }

    let fromClient = ''
    let clientBytes = 0
    process.stdin.on('data', (chunk: string) => {
        clientBytes += Buffer.byteLength(chunk)
        if (clientBytes > PTY_DAEMON_MAX_LINE_BYTES && chunk.indexOf('\n') < 0) {
            daemon.destroy()
            return
        }
        fromClient += chunk
        clientBytes = Buffer.byteLength(fromClient)
        fromClient = takeLines(fromClient, (line) => {
            let m: ClientMessage | null = null
            try {
                m = JSON.parse(line) as ClientMessage
            } catch {
                daemon.destroy()
                return
            }
            if (!helloSeen) {
                helloSeen = true
                if (!m || m.t !== 'hello') {
                    daemon.destroy()
                    return
                }
                daemon.write(JSON.stringify({ t: 'hello', token, protocol: m.protocol, peer: 'remote' } satisfies ClientMessage) + '\n')
                return
            }
            if (m && m.t === 'spawn') m = hostSpawn(m, process.env)
            daemon.write(JSON.stringify(m) + '\n')
        })
        clientBytes = Buffer.byteLength(fromClient)
    })
    process.stdin.on('end', () => daemon.end())
    process.stdin.on('error', () => daemon.destroy())
    process.stdout.on('error', () => daemon.destroy())
}

if (require.main === module) main()
