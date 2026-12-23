import { spawn } from 'child_process'
import { isValidRemoteHost, shQuote } from '../../shared/remoteSession'
import { GROUP_MAC_ID, type GroupTold } from '../../shared/macGroup'
import { lastStderrLine, maskSshLine } from '../ptyDaemon/remoteTransport'
import { groupSshArgs, privateFolder, sshControlPath } from './groupFiles'

const TIMEOUT_MS = 30_000
const CONNECT_TIMEOUT_SECONDS = 10
const CONTROL_PERSIST_SECONDS = 120
const KILL_GRACE_MS = 2_000
const INFO_MAX_BYTES = 256 * 1024
export const TOLD_SENTINEL = '__CLIM_GROUP_TOLD__'
const ASK_SENTINEL = '__CLIM_GROUP_SAYS__'
const OPEN_SENTINEL = '__CLIM_GROUP_OPEN__'

export interface OverSshOptions {
    sshBinary?: string
    /** ssh's ControlPath folder, shared with the Control API's calls. */
    controlDir: string
    timeoutMs?: number
    /** Another connection than the one the rest of the app uses (`signInControlPath`). */
    controlPath?: string
    /** More of ssh's options (`signInHostKeys`). */
    options?: string[]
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

/** What that Mac's app says of the group, from the file only its own user can write. */
export const askCommand = (): string => `exec /bin/sh -c ${shQuote([
    'f="${CLIMANAGER_HOME:-$HOME/.climanager}/group/info.json"',
    `echo ${ASK_SENTINEL}`,
    `[ -f "$f" ] && head -c ${INFO_MAX_BYTES} "$f"`,
    'echo'
].join('\n'))}`

/** CLI Manager is open there: something listens where its Control API says it does. The file is gone when it was quit. */
const openCommand = (): string => `exec /bin/sh -c ${shQuote([
    'f="${CLIMANAGER_HOME:-$HOME/.climanager}/control-api.json"',
    'p=$(sed -n \'s|.*"url": *"http://127.0.0.1:\\([0-9][0-9]*\\)".*|\\1|p\' "$f" 2>/dev/null)',
    `[ -n "$p" ] && /usr/bin/nc -z -w 3 127.0.0.1 "$p" >/dev/null 2>&1 && echo ${OPEN_SENTINEL}`,
    'exit 0'
].join('\n'))}`

export async function openOverSsh(destination: string, options: OverSshOptions): Promise<boolean> {
    return (await runOverSsh(destination, openCommand(), Buffer.alloc(0), options)).split('\n').some((line) => line.trim() === OPEN_SENTINEL)
}

/** It has no such file: an app from before decision 0035, or one that was never open. */
export class NothingSaid extends Error {}

/** Tells one Mac of the group, over this Mac's own ssh. Doing it twice changes nothing there. */
export async function tellOverSsh(destination: string, told: GroupTold, options: OverSshOptions): Promise<void> {
    const body = Buffer.from(JSON.stringify(told))
    const out = await runOverSsh(destination, tellCommand(told.from, body.length), body, options)
    if (!out.split('\n').some((line) => line.trim() === TOLD_SENTINEL)) throw new Error('It did not say that it has it.')
}

/**
 * Asks one Mac what it knows. Never its Control API: any program there can answer on that port while the app is closed,
 * and what is said here decides who is in the group.
 */
export async function askOverSsh(destination: string, options: OverSshOptions): Promise<unknown> {
    const out = await runOverSsh(destination, askCommand(), Buffer.alloc(0), options)
    const lines = out.split('\n')
    const said = lines.slice(lines.findIndex((line) => line.trim() === ASK_SENTINEL) + 1).join('\n').trim()
    if (!said) throw new NothingSaid('Its CLI Manager has written nothing about groups yet.')
    return JSON.parse(said)
}

function runOverSsh(destination: string, command: string, input: Buffer, options: OverSshOptions): Promise<string> {
    if (!isValidRemoteHost(destination)) return Promise.reject(new Error('The entry does not hold a valid ssh destination.'))
    try {
        privateFolder(options.controlDir)
    } catch (error) {
        return Promise.reject(error)
    }
    return new Promise((resolve, reject) => {
        const child = spawn(options.sshBinary ?? 'ssh', [
            ...groupSshArgs(destination),
            '-o', 'BatchMode=yes',
            '-o', `ConnectTimeout=${CONNECT_TIMEOUT_SECONDS}`,
            '-o', 'ControlMaster=auto',
            '-o', `ControlPath=${options.controlPath ?? sshControlPath(destination, options.controlDir)}`,
            '-o', `ControlPersist=${CONTROL_PERSIST_SECONDS}`,
            ...(options.options ?? []),
            destination,
            command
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
        const settle = (done: () => void): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            done()
        }
        const timer = setTimeout(() => {
            end('SIGTERM')
            setTimeout(() => end('SIGKILL'), KILL_GRACE_MS).unref()
            settle(() => reject(new Error('No answer in time.')))
        }, options.timeoutMs ?? TIMEOUT_MS)
        child.once('error', (error) => settle(() => reject(error)))
        child.stdin.on('error', () => undefined)
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => { if (out.length < 2 * INFO_MAX_BYTES) out += chunk })
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => { err = (err + chunk).slice(-4_096) })
        child.once('close', (code) => {
            if (code === 0) return settle(() => resolve(out))
            const last = lastStderrLine(err)
            settle(() => reject(new Error(last ? maskSshLine(last) : `ssh ended (exit ${code ?? 'signal'}).`)))
        })
        child.stdin.end(input)
    })
}
