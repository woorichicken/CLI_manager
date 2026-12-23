import { groupSshArgs } from './groupFiles'
import { spawn } from 'child_process'
import { mkdirSync } from 'fs'
import { join } from 'path'
import { isValidRemoteHost, shQuote } from '../../shared/remoteSession'
import { GROUP_MAC_ID, type GroupTold } from '../../shared/macGroup'
import { lastStderrLine, maskSshLine } from '../ptyDaemon/remoteTransport'

const TELL_TIMEOUT_MS = 30_000
const CONNECT_TIMEOUT_SECONDS = 10
const CONTROL_PERSIST_SECONDS = 120
const KILL_GRACE_MS = 2_000
export const TOLD_SENTINEL = '__CLIM_GROUP_TOLD__'

export interface TellOptions {
    sshBinary?: string
    /** ssh's ControlPath folder, shared with the Control API's calls. */
    controlDir: string
    timeoutMs?: number
}

/**
 * Puts stdin into `<CLI Manager's folder>/group/told/<from>.json` on the host. A connection cut half-way leaves the file
 * of before: the bytes are counted, and only a whole one takes the name its app reads.
 */
export function tellCommand(from: string, bytes: number): string {
    if (!GROUP_MAC_ID.test(from) || !Number.isSafeInteger(bytes)) throw new Error('not a Mac id')
    const script = [
        'set -e',
        'umask 077',
        'd="${CLIMANAGER_HOME:-$HOME/.climanager}/group/told"',
        'mkdir -p "$d"',
        `t="$d/.${from}.$$"`,
        'trap \'rm -f "$t"\' EXIT',
        'cat > "$t"',
        `[ "$(wc -c < "$t" | tr -d " ")" = ${bytes} ]`,
        `mv -f "$t" "$d/${from}.json"`,
        `echo ${TOLD_SENTINEL}`
    ].join('\n')
    return `exec /bin/sh -c ${shQuote(script)}`
}

/** Tells one Mac of the group, over this Mac's own ssh. Doing it twice changes nothing there. */
export function tellOverSsh(destination: string, told: GroupTold, options: TellOptions): Promise<void> {
    if (!isValidRemoteHost(destination)) return Promise.reject(new Error('The entry does not hold a valid ssh destination.'))
    const body = Buffer.from(JSON.stringify(told))
    mkdirSync(options.controlDir, { recursive: true, mode: 0o700 })
    return new Promise((resolve, reject) => {
        const child = spawn(options.sshBinary ?? 'ssh', [
            ...groupSshArgs(destination),
            '-o', 'BatchMode=yes',
            '-o', `ConnectTimeout=${CONNECT_TIMEOUT_SECONDS}`,
            '-o', 'ControlMaster=auto',
            '-o', `ControlPath=${join(options.controlDir, '%C')}`,
            '-o', `ControlPersist=${CONTROL_PERSIST_SECONDS}`,
            destination,
            tellCommand(told.from, body.length)
        ], { stdio: ['pipe', 'pipe', 'pipe'], detached: true })
        let out = ''
        let err = ''
        let settled = false
        const end = (name: NodeJS.Signals): void => {
            try {
                if (child.pid) process.kill(-child.pid, name)
            } catch {
                // gone already
            }
        }
        const settle = (error?: Error): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            if (error) reject(error)
            else resolve()
        }
        const timer = setTimeout(() => {
            end('SIGTERM')
            setTimeout(() => end('SIGKILL'), KILL_GRACE_MS).unref()
            settle(new Error('No answer in time.'))
        }, options.timeoutMs ?? TELL_TIMEOUT_MS)
        child.once('error', (error) => settle(error))
        child.stdin.on('error', () => undefined)
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => { out = (out + chunk).slice(-4_096) })
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => { err = (err + chunk).slice(-4_096) })
        child.once('close', (code) => {
            if (code === 0 && out.split('\n').some((line) => line.trim() === TOLD_SENTINEL)) return settle()
            const last = lastStderrLine(err)
            settle(new Error(last ? maskSshLine(last) : `ssh ended (exit ${code ?? 'signal'}).`))
        })
        child.stdin.end(body)
    })
}
