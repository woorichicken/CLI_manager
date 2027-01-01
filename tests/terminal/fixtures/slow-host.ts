import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { RemoteTranscripts, type RemoteTranscriptsDeps, type RemoteTranscriptSession } from '../../../src/main/RemoteTranscripts'
import { sandbox, type Sandbox } from './fake-ssh-host'
import { removeFolder } from './remove-folder'

/** `silent`: the ssh stays up and passes nothing on. `cutAfter`: the line drops after so many bytes. */
export interface Line { bytesPerSecond: number; cutAfter?: number; silent?: boolean }

/** One the app gave up (SIGKILL) could not take itself off the list. */
function isRunning(pid: number): boolean {
    try {
        return process.kill(pid, 0)
    } catch {
        return false
    }
}

/**
 * The sandbox's ssh behind a line of a given speed, read anew by every ssh. A terminal's own (`-t`) is not slowed.
 * An ssh already open keeps the speed it began with: after `speed({ silent })`, wait for `openRequests()` to be 0 before
 * writing what must not come through.
 */
export function slowSsh(box: Sandbox): { ssh: string; speed: (line: Line) => void; openRequests: () => number; receivedBytes: () => number } {
    const settings = join(box.root, 'line.json')
    const received = join(box.root, 'received')
    const requests = join(box.root, 'open-requests')
    const ssh = join(box.bin, 'slow-ssh')
    mkdirSync(requests)
    writeFileSync(received, '')
    writeFileSync(ssh, `#!/bin/sh
for a in "$@"; do [ "$a" = -t ] && exec ${JSON.stringify(join(box.bin, 'ssh'))} "$@"; done
exec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(box.bin, 'slow-ssh.cjs'))} "$@"
`, { mode: 0o755 })
    writeFileSync(join(box.bin, 'slow-ssh.cjs'), `
const { spawn } = require('child_process'), fs = require('fs')
const request = ${JSON.stringify(requests)} + '/' + process.pid
const ended = () => fs.rmSync(request, { force: true })
fs.writeFileSync(request, '') // before the speed is read: one that is not listed yet will read the new speed
process.on('exit', ended)
const { bytesPerSecond, cutAfter = Infinity, silent } = JSON.parse(fs.readFileSync(${JSON.stringify(settings)}, 'utf8'))
if (silent) return ended(), void setTimeout(() => process.exit(255), 60_000)
const child = spawn(${JSON.stringify(join(box.bin, 'ssh'))}, process.argv.slice(2), { stdio: ['ignore', 'pipe', 'ignore'] })
const closed = new Promise((done) => child.on('close', done))
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
;(async () => {
    const start = Date.now()
    let sent = 0
    for await (const chunk of child.stdout) {
        for (let at = 0; at < chunk.length; at += 16384) {
            const piece = chunk.subarray(at, Math.min(at + 16384, at + cutAfter - sent))
            await new Promise((done) => process.stdout.write(piece, done))
            sent += piece.length
            fs.appendFileSync(${JSON.stringify(received)}, piece.length + '\\n')
            if (sent >= cutAfter) { child.kill('SIGKILL'); process.exit(255) }
            const early = start + sent / bytesPerSecond * 1000 - Date.now()
            if (early > 0) await sleep(early)
        }
    }
    process.exit(await closed ?? 255)
})()
`)
    return {
        ssh,
        speed: (line) => writeFileSync(settings, JSON.stringify(line)),
        openRequests: () => readdirSync(requests).filter((pid) => isRunning(Number(pid))).length,
        receivedBytes: () => readFileSync(received, 'utf8').split('\n').reduce((sum, n) => sum + Number(n), 0)
    }
}

export const line = (session: number, n: number, bytes: number): string => JSON.stringify({ session, n, text: String.fromCharCode(97 + (n % 26)).repeat(bytes) }) + '\n'
const uuid = (n: number): string => `a50b5e3c-7000-4000-8000-${String(n).padStart(12, '0')}`

/** A host with `count` Claude sessions of `bytesEach`, behind slowSsh. */
export function slowHost(count: number, bytesEach: number, python: boolean) {
    const box = sandbox()
    const registry = join(box.home, '.claude/sessions')
    const project = join(box.home, '.claude/projects/p')
    mkdirSync(registry, { recursive: true })
    mkdirSync(project, { recursive: true })
    const ids = Array.from({ length: count }, (_, n) => `s${n}`)
    const transcript = (n: number): string => join(project, `${uuid(n)}.jsonl`)
    const conversation = (n: number) => ({ agent: 'claude' as const, id: uuid(n) })
    ids.forEach((_, n) => {
        writeFileSync(join(registry, `${1000 + n}.json`), JSON.stringify({ sessionId: uuid(n), entrypoint: 'cli' }))
        writeFileSync(transcript(n), Array.from({ length: Math.ceil(bytesEach / 8192) }, (_, i) => line(n, i, 8192)).join(''))
    })
    const all = ids.map((_, n) => 1000 + n)
    writeFileSync(join(box.bin, 'ps'), `#!/bin/sh\ncase "$*" in *args=*) cat <<'END'\n${all.map((pid) => `${pid} 1 ${pid} ${pid} claude`).join('\n')}\nEND\n;; *) cat <<'END'\n${all.map((pid) => `${pid} 1`).join('\n')}\nEND\n;; esac\n`, { mode: 0o755 })
    writeFileSync(join(box.bin, 'lsof'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    if (!python) writeFileSync(join(box.bin, 'python3'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })

    const { ssh, speed, receivedBytes } = slowSsh(box)
    const sessions = (watched?: string): RemoteTranscriptSession[] => ids.map((sessionId, n) => ({ sessionId, pid: 1000 + n, target: { host: 'fakehost' }, watched: sessionId === watched }))
    const start = (watched?: string, connected = () => sessions(watched), onConversation: RemoteTranscriptsDeps['onConversation'] = () => undefined): RemoteTranscripts => new RemoteTranscripts({
        sessions: connected,
        onConversation,
        dir: join(box.root, 'copies'), controlDir: join(box.root, 'cm'), sshBinary: ssh, tickMs: 200
    })
    const read = (file: string): string => { try { return readFileSync(file, 'utf8') } catch { return '' } }
    return {
        box, registry, sessions, start, speed, transcript, conversation, ids,
        same: (remote: RemoteTranscripts, n: number): boolean => read(remote.copyPath(ids[n])) === read(transcript(n)),
        copied: (remote: RemoteTranscripts): number => ids.reduce((sum, id) => { try { return sum + statSync(remote.copyPath(id)).size } catch { return sum } }, 0),
        receivedBytes,
        remove: () => removeFolder(box.root)
    }
}
