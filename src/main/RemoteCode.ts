import { spawn, type ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import { groupSshArgs } from './group/groupFiles'
import { pipeline } from 'stream/promises'
import { createGzip } from 'zlib'
import { remoteCodeCreate } from './RemoteCodeFolder'
import { remoteCodePlan, remoteCodeSnapshot } from './RemoteCodeSnapshot'
import { remoteSyncCommand } from './RemoteTranscripts'
import { classifySshFailure, isValidRemoteHost, remoteCodeFolder, SSH_FAILURE_MESSAGE, validCodeId, type RemoteTarget } from '../shared/remoteSession'

const uploads = new Set<ChildProcess>()

export function stopCodeUploads(): void {
    for (const child of uploads) child.kill('SIGKILL')
}

/** Transfer on stdin. A banner, an incomplete transfer or a failed shell must never start a command. */
function upload(ssh: string, host: string, command: string, payload: AsyncIterable<Buffer>,
    files: { path: string }[], { signal, idleMs = 60_000 }: UploadOptions): Promise<string | null> {
    return new Promise(resolve => {
        const child = spawn(ssh, [...groupSshArgs(host), '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', host, remoteSyncCommand(command)])
        uploads.add(child)
        let out = '', err = ''
        let stalled = false
        const stop = () => { child.kill('SIGKILL') }
        signal?.addEventListener('abort', stop, { once: true })
        const timer = setTimeout(() => { stalled = true; stop() }, idleMs)
        // Gzip pauses with ssh's stdin. The host can still be unpacking after our last write.
        const gzip = createGzip({ level: 1 })
        gzip.on('data', () => timer.refresh())
        child.stdout.on('data', data => {
            out = (out + data).slice(-256)
            if (out.endsWith('unpacking\n')) timer.refresh()
        })
        child.stderr.on('data', data => { if (err.length < 8192) err += data })
        child.on('error', () => { clearTimeout(timer); resolve('Could not run ssh.') })
        child.on('close', status => {
            signal?.removeEventListener('abort', stop)
            uploads.delete(child)
            clearTimeout(timer)
            if (stalled) return resolve(`No progress for ${idleMs / 1000} seconds. Check the connection and free space on the host.`)
            const last = out.trimEnd().split('\n').pop() ?? ''
            if (status === 0 && last === 'created') return resolve(null)
            const issue = status === 1 && /^code-(outside|conflict) (\d+)$/.exec(last)
            if (issue && files[Number(issue[2])]) {
                const { path } = files[Number(issue[2])]
                const name = JSON.stringify(path)
                if (issue[1] === 'outside') return resolve(`The link ${name} points outside the project on this host.`)
                const key = path.normalize().toLowerCase()
                const other = files.find(file => file.path !== path && file.path.normalize().toLowerCase() === key)
                const names = other ? `${name} and ${JSON.stringify(other.path)}` : name
                return resolve(`File name conflict on this host for ${names}. Check letter case and Unicode normalization.`)
            }
            const reason = status === 255 && classifySshFailure(err)
            resolve(reason ? SSH_FAILURE_MESSAGE[reason] : 'Check ssh, Python 3, tmux and free space on the host.')
        })
        void pipeline(payload, gzip, child.stdin).catch(() => child.kill())
    })
}

interface UploadOptions { signal?: AbortSignal; idleMs?: number }

export class RemoteCodeError extends Error {}

/** Both the dialog and the Control API prepare the project before registering any session. */
export async function sendRemoteCode(ssh: string, cwd: string, target: RemoteTarget, preview?: unknown, options: UploadOptions = {}): Promise<RemoteTarget> {
    options.signal?.throwIfAborted()
    if (!isValidRemoteHost(target.host) || target.via || target.tmux) throw new RemoteCodeError('Choose a new ssh session to send code.')
    const plan = await remoteCodePlan(cwd)
    if (!plan) throw new RemoteCodeError('Choose the root of a Git project with a commit.')
    const { preview: current, files } = plan
    if (current.problem) throw new RemoteCodeError(current.problem)
    const { commit, excluded } = current
    let id = current.id
    if (preview !== undefined) {
        const shown = preview as { id?: unknown; commit?: unknown } | null
        if (!validCodeId(shown?.id) || shown?.commit !== commit) {
            throw new RemoteCodeError('The project commit changed. Check the commit before sending.')
        }
        id = shown.id
    }
    const code = { id, commit, excluded, owner: randomUUID() }
    const folder = remoteCodeFolder(id)
    options.signal?.throwIfAborted()
    const error = await upload(ssh, target.host, `command -v tmux >/dev/null || exit 1\n${remoteCodeCreate(code)}`, remoteCodeSnapshot(cwd, files), files, options)
    options.signal?.throwIfAborted()
    if (error) throw new RemoteCodeError(`Could not send code to ${folder}. ${error}`)
    return { ...target, cwd: folder, code }
}
