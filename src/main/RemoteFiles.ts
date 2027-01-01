import { groupSshArgs, sshControlPath } from './group/groupFiles'
import { endSsh } from './endSsh'
import { spawn, type ChildProcessByStdio } from 'child_process'
import type { Readable, Writable } from 'stream'
import { createHash, randomBytes } from 'crypto'
import { constants, chmodSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { open, realpath } from 'fs/promises'
import { homedir } from 'os'
import { basename, dirname, join } from 'path'
import { isValidRemoteHost, remoteHostLabel, shQuote } from '../shared/remoteSession'
import type { AttachResult, LocalPreview, RemoteFileResult } from '../shared/conversation'
import { MAX_ATTACH_BYTES } from '../shared/conversation'
import { BROWSER_PAGE_EXTENSIONS, fileExtension, IMAGE_EXTENSIONS, isFinderAlias, SYSTEM_TYPES } from '../shared/fileKinds'
import { PHONE_IMAGE_PREVIEW_BYTES, PHONE_TEXT_PREVIEW_BYTES, PHONE_MAX_DOWNLOAD_BYTES, PHONE_MAX_DOC_BYTES, type PhoneFileRefusal } from '../shared/phone'
import { phoneHostBytes, phoneHostCheck, phoneReadScript } from './phone/phoneHostRead'
import { isProtectedPath, MAX_PATH_BYTES, protectedPlaces, usablePath } from './phone/phoneFileAccess'
import { remoteSyncCommand } from './RemoteTranscripts'
import { resolveChatPath } from '../renderer/src/components/ChatView/chatLib'

/** As the Mac's document frame (0013): a report up to 64 MB. */
export const REMOTE_FILE_MAX_BYTES = 64 * 1024 * 1024
const PROBE_TIMEOUT_MS = 15_000
const COPY_TIMEOUT_MS = 120_000
const MAX_PATH = 4096
const PREVIEW_HEADER_BYTES = 8 * 1024

export interface RemoteFileSession {
    host: string
    cwd?: string
    hostOwned?: boolean
}

export interface RemoteFilesDeps {
    /** userData/remote-files: one 0700 folder per session, 0600 copies. */
    dir: string
    controlDir: string
    sshBinary?: string
    session: (sessionId: string) => RemoteFileSession | null
    /** The paths this remote session's chat shows, resolved against its host folder with `~` kept. */
    mentioned: (sessionId: string, cwd: string | undefined) => Promise<ReadonlySet<string>>
}

/**
 * The host's home as the chat's resolver and link list take it: `/~`, so `~/a` resolves to `/~/a`. The link list keeps
 * only paths that start with `/` (chatMentions.ts addTarget).
 */
export const REMOTE_CHAT_HOME = '/~'

/**
 * How a path in a remote chat is written down: against the host folder, `~` left for the host to expand. The chat's
 * resolver writes a `~/proj` folder as `/~/proj/…` (it knows absolute folders only): read back as `~/proj/…`.
 */
export function remoteChatPath(raw: string, cwd: string | undefined): string {
    return tidyHostPath(resolveChatPath(raw, cwd, REMOTE_CHAT_HOME))
}

export function sameRemoteFile(current: RemoteFileSession | null, host: string, raw: string, requested: string): boolean {
    return current?.host === host && remoteChatPath(raw, current.cwd) === requested
}

export function tidyHostPath(path: string): string {
    return path === '/~' || path.startsWith('/~/') ? path.slice(1) : path
}

/** Where a full path written in the chat would be on this Mac, its own home for `~/`; null for one that is not plain. */
function placeOnThisMac(path: string): string | null {
    const place = path.startsWith('~/') ? `${homedir().replace(/\/+$/, '')}/${path.slice(2)}` : path
    return usablePath(place) === place ? place : null
}

export type PhoneHostFile =
    | { ok: true; bytes: Buffer; requested: string; name: string; extension: string; modifiedAt: string }
    | { ok: false; reason: PhoneFileRefusal }

export class RemoteFiles {
    constructor(private readonly deps: RemoteFilesDeps) {}

    session(id: string): RemoteFileSession | null {
        return this.deps.session(id)
    }

    async phoneNamed(id: string, requested: string): Promise<boolean> {
        const session = this.session(id)
        if (!session) return false
        const names = await this.deps.mentioned(id, session.cwd)
        return [...names].some(name => tidyHostPath(name) === requested)
    }

    async fetchPhone(sessionId: string, raw: string, signal: AbortSignal, maxBytes = REMOTE_FILE_MAX_BYTES): Promise<PhoneHostFile> {
        const session = this.session(sessionId)
        if (!session || !isValidRemoteHost(session.host)) return { ok: false, reason: 'unknown_session' }
        if (!raw || Buffer.byteLength(raw) > MAX_PATH_BYTES || /[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, reason: 'bad_path' }
        const requested = remoteChatPath(raw, session.cwd)
        if (!session.cwd && !requested.startsWith('/') && !requested.startsWith('~/')) return { ok: false, reason: 'unknown_cwd' }
        const absolute = requested.startsWith('~/') ? '/' + requested : requested
        if (usablePath(absolute) !== absolute) return { ok: false, reason: 'bad_path' }
        const refused = (): PhoneFileRefusal | null => {
            if (signal.aborted) return 'revoked'
            const latest = this.session(sessionId)
            if (!latest) return 'unknown_session'
            return sameRemoteFile(latest, session.host, raw, requested) ? null : 'session_changed'
        }
        if (!(await this.phoneNamed(sessionId, requested))) return { ok: false, reason: 'not_mentioned' }
        const beforeProbe = refused()
        if (beforeProbe) return { ok: false, reason: beforeProbe }

        const limit = Math.min(maxBytes, REMOTE_FILE_MAX_BYTES, PHONE_MAX_DOWNLOAD_BYTES, PHONE_MAX_DOC_BYTES)
        const ask = async (size: number, timeout: number, fingerprint?: string) => {
            const marker = `CLIM-PHONE-${randomBytes(16).toString('hex')}`
            const script = phoneReadScript(requested, session.hostOwned ? undefined : session.cwd, limit, marker, fingerprint)
            const output = await this.ssh(session.host, script, size + 64 * 1024, timeout, undefined, signal)
            return output && afterSentinel(output, marker)
        }
        const probe = await ask(0, PROBE_TIMEOUT_MS)
        const beforeCopy = refused()
        if (beforeCopy) return { ok: false, reason: beforeCopy }
        if (!probe) return { ok: false, reason: 'unreachable' }
        const checked = phoneHostCheck(probe, limit)
        if (!checked.ok) return checked
        const copy = await ask(checked.size, COPY_TIMEOUT_MS, checked.fingerprint)
        const afterCopy = refused()
        if (afterCopy) return { ok: false, reason: afterCopy }
        const bytes = phoneHostBytes(copy, checked.size)
        if (typeof bytes === 'string') return { ok: false, reason: bytes }
        return { ok: true, bytes, requested, name: basename(requested).normalize('NFC'), extension: fileExtension(checked.real), modifiedAt: checked.modifiedAt }
    }

    /** `maxBytes`: a smaller limit than the app's own — the host says the size before anything is copied. */
    async fetch(sessionId: string, raw: string, maxBytes = REMOTE_FILE_MAX_BYTES, preview?: LocalPreview): Promise<RemoteFileResult> {
        const limit = Math.min(maxBytes, REMOTE_FILE_MAX_BYTES)
        const session = this.deps.session(sessionId)
        if (!session) return refuse('not_remote', 'This is not a session on another machine.')
        if (!raw || raw.length > MAX_PATH || /[\u0000-\u001f\u007f]/.test(raw)) return refuse('bad_path', 'That is not a path the app can ask for.')
        const path = remoteChatPath(raw, session.cwd)
        const stillCurrent = () => sameRemoteFile(this.session(sessionId), session.host, raw, path)
        const changed = () => refuse('not_remote', 'The session or its folder changed. Open the link again.')
        const named = new Set([...(await this.deps.mentioned(sessionId, session.cwd))].map(tidyHostPath))
        if (!stillCurrent()) return changed()
        if (!named.has(path)) return refuse('not_mentioned', 'Only files this conversation names can be opened from the host.')

        const sentinel = `CLIM-RF-${randomBytes(6).toString('hex')}`
        const probe = await this.ssh(session.host, probeScript(path, sentinel), 64 * 1024, PROBE_TIMEOUT_MS)
        if (!stillCurrent()) return changed()
        if (!probe) return refuse('unreachable', `Could not reach ${remoteHostLabel(session.host)}.`)
        const lines = afterSentinel(probe, sentinel)?.toString('utf-8').split('\n') ?? []
        if (lines.length === 2 && lines[0] === 'missing' && lines[1] === '') {
            const notOnHost = (name: string): string => `${name} is not on ${remoteHostLabel(session.host)}.`
            const localPath = preview && raw === path ? placeOnThisMac(raw) : null
            if (!preview || !localPath || !(await this.deps.mentioned(sessionId, undefined)).has(raw)) return refuse('missing', notOnHost(raw))
            const canPreview = await this.canPreviewHere(localPath, preview)
            if (!stillCurrent()) return changed()
            if (!canPreview) return refuse('missing', `${notOnHost(raw)} This Mac has nothing to show there either.`)
            return { status: 'refused', reason: 'missing', localPath, message: `${notOnHost(raw === localPath ? basename(raw) : raw)} It is on this Mac.` }
        }
        if (lines[0] === 'unreadable') return refuse('unreadable', `${remoteHostLabel(session.host)} could not open ${raw}.`)
        if (lines[0] === 'notfile') return refuse('not_file', `${raw} is not a file.`)
        if (lines[0] === 'noresolve') return refuse('unreachable', `${remoteHostLabel(session.host)} cannot tell where ${raw} really points (no realpath or readlink -f), so it stays there.`)
        if (lines[0] !== 'ok' || lines.length !== 6 || lines[5] !== '' || !lines[3].startsWith('/')) return refuse('unreachable', `${remoteHostLabel(session.host)} gave no answer about ${raw}.`)
        const [, home, realHome, real, sizeText] = lines
        const size = Number(sizeText)
        const homes = [home, realHome].filter(Boolean)
        if (isProtectedPath(real, homes) || isProtectedPath(path.replace(/^~(?=\/)/, home || '~'), homes)) {
            return refuse('protected', `${raw} is on the protected list (keys, credentials, the shell's secrets) and stays on ${remoteHostLabel(session.host)}.`)
        }
        if (!Number.isFinite(size) || size > limit) return refuse('too_large', `${raw} is larger than ${Math.round(limit / 1024 / 1024)} MB.`)

        const copy = await this.ssh(session.host, copyScript(path, real, sentinel), REMOTE_FILE_MAX_BYTES + 64 * 1024, COPY_TIMEOUT_MS)
        const bytes = copy && afterSentinel(copy, sentinel)
        if (!bytes) return refuse('unreachable', `The copy from ${remoteHostLabel(session.host)} did not finish.`)
        if (bytes.length > REMOTE_FILE_MAX_BYTES) return refuse('too_large', `${raw} is larger than 64 MB.`)
        if (!stillCurrent()) return changed()

        const folder = join(this.deps.dir, sessionId, createHash('sha256').update(real).digest('hex').slice(0, 12))
        mkdirSync(folder, { recursive: true, mode: 0o700 })
        const local = join(folder, basename(real) || 'file')
        writeFileSync(local, bytes, { mode: 0o600 })
        chmodSync(local, 0o600)
        return { status: 'ok', path: local, hostPath: session.hostOwned ? raw : real, host: session.host }
    }

    private async canPreviewHere(path: string, mode: LocalPreview): Promise<boolean> {
        try {
            const extension = fileExtension(path)
            if (SYSTEM_TYPES.has(extension)) return false
            const { homes, places } = await protectedPlaces(homedir(), [dirname(this.deps.dir)])
            if (isProtectedPath(path, homes, places)) return false
            const real = await realpath(path)
            if (isProtectedPath(real, homes, places) || fileExtension(real) !== extension) return false
            const image = IMAGE_EXTENSIONS.includes(extension)
            const page = mode === 'preview' && BROWSER_PAGE_EXTENSIONS.has(extension)
            const limit = image ? PHONE_IMAGE_PREVIEW_BYTES : page ? PHONE_MAX_DOC_BYTES : PHONE_TEXT_PREVIEW_BYTES
            const file = await open(real, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW | constants.O_NOCTTY)
            try {
                const stat = await file.stat()
                if (!stat.isFile() || stat.size > limit) return false
                const head = Buffer.alloc(Math.min(stat.size, PREVIEW_HEADER_BYTES))
                const { bytesRead } = await file.read(head, 0, head.length, 0)
                const bytes = head.subarray(0, bytesRead)
                return !isFinderAlias(bytes) && (image || !bytes.includes(0))
            } finally {
                await file.close()
            }
        } catch {
            return false
        }
    }

    /**
     * A file the person attached in a remote session's chat, written on the host (`~/.climanager/chat-attachments/<day>/`,
     * 0700 folder, 0600 file) so the agent there can read the `@path` the message names. The stored name is ASCII
     * (as saveChatAttachment's): the agent's mention ends at a space and macOS hands Korean names in NFD.
     */
    async upload(sessionId: string, name: string, bytes: Uint8Array): Promise<AttachResult> {
        const session = this.deps.session(sessionId)
        if (!session) return { status: 'rejected', reason: 'unreadable', message: 'This is not a session on another machine.' }
        if (bytes.byteLength > MAX_ATTACH_BYTES) {
            return { status: 'rejected', reason: 'too_large', message: `Files are limited to ${MAX_ATTACH_BYTES / 1024 / 1024} MB.` }
        }
        const sentinel = `CLIM-RU-${randomBytes(6).toString('hex')}`
        const answer = await this.ssh(session.host, uploadScript(attachmentFileName(name), sentinel, bytes.byteLength), 64 * 1024, COPY_TIMEOUT_MS, bytes)
        const lines = answer && afterSentinel(answer, sentinel)?.toString('utf-8').split('\n')
        if (!lines || lines[0] !== 'ok' || !lines[1]?.startsWith('/')) {
            return { status: 'rejected', reason: 'unreadable', message: `Could not copy the file to ${remoteHostLabel(session.host)}.` }
        }
        return { status: 'attached', path: lines[1] }
    }

    /** A closed session's copies go with it. */
    forget(sessionId: string): void {
        if (!/^[A-Za-z0-9-]+$/.test(sessionId)) return
        rmSync(join(this.deps.dir, sessionId), { recursive: true, force: true })
    }

    private ssh(host: string, script: string, maxBytes: number, timeoutMs: number, input?: Uint8Array, signal?: AbortSignal): Promise<Buffer | null> {
        mkdirSync(this.deps.controlDir, { recursive: true, mode: 0o700 })
        return new Promise((resolve) => {
            const chunks: Buffer[] = []
            let size = 0
            let stopped = false
            const child = spawn(this.deps.sshBinary ?? 'ssh', [
                ...groupSshArgs(host),
                '-o', 'BatchMode=yes',
                '-o', 'ConnectTimeout=5',
                '-o', 'ControlMaster=auto',
                '-o', `ControlPath=${sshControlPath(host, this.deps.controlDir)}`,
                '-o', 'ControlPersist=120',
                host,
                remoteSyncCommand(script)
            ], { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'ignore'] }) as ChildProcessByStdio<Writable | null, Readable, null>
            if (input && child.stdin) {
                child.stdin.on('error', () => undefined)
                child.stdin.end(Buffer.from(input.buffer, input.byteOffset, input.byteLength))
            }
            const stop = (): void => {
                stopped = true
                chunks.length = 0
                endSsh(child)
            }
            signal?.addEventListener('abort', stop, { once: true })
            const timer = setTimeout(stop, timeoutMs)
            child.stdout.on('data', (chunk: Buffer) => {
                size += chunk.length
                if (signal?.aborted || size > maxBytes) {
                    stop()
                    return
                }
                chunks.push(chunk)
            })
            child.on('error', () => {
                signal?.removeEventListener('abort', stop)
                clearTimeout(timer)
                resolve(null)
            })
            child.on('close', (code) => {
                signal?.removeEventListener('abort', stop)
                clearTimeout(timer)
                resolve(code === 0 && !stopped ? Buffer.concat(chunks) : null)
            })
        })
    }
}

function refuse(reason: Extract<RemoteFileResult, { status: 'refused' }>['reason'], message: string): RemoteFileResult {
    return { status: 'refused', reason, message }
}

const SAFE_EXTENSION = /^[a-z0-9]{1,8}$/

function attachmentFileName(name: string): string {
    const extension = name.normalize('NFC').split('.').pop()?.toLowerCase() ?? ''
    return `${Date.now()}-${randomBytes(4).toString('hex')}${SAFE_EXTENSION.test(extension) && extension !== name.toLowerCase() ? `.${extension}` : ''}`
}

/**
 * Writes stdin to a new file under the host's attachments folder and answers its absolute path. A login profile that
 * reads stdin takes bytes before `cat` sees them, so a file of another size is removed and refused.
 */
function uploadScript(fileName: string, sentinel: string, size: number): string {
    return [
        'umask 077',
        `d="$HOME/.climanager/chat-attachments/$(date +%Y-%m-%d)"`,
        'mkdir -p "$d" || exit 3',
        `f="$d/"${shQuote(fileName)}`,
        'cat > "$f" || { rm -f "$f"; exit 4; }',
        `[ "$(wc -c < "$f" | tr -d ' ')" = ${size} ] || { rm -f "$f"; exit 5; }`,
        `printf '%s\\n' ${shQuote(sentinel)}`,
        `printf 'ok\\n%s\\n' "$f"`
    ].join('\n')
}

/** What the login profile printed comes before the sentinel line; the answer is after it. */
function afterSentinel(output: Buffer, sentinel: string): Buffer | null {
    const marker = Buffer.from(`${sentinel}\n`)
    const at = output.indexOf(marker)
    return at < 0 ? null : output.subarray(at + marker.length)
}

/** Expands `~` on the host, follows links to the real file, answers its home, real path and size. */
function probeScript(path: string, sentinel: string): string {
    return [
        `printf '%s\\n' ${shQuote(sentinel)}`,
        `p=${shQuote(path)}`,
        'case "$p" in "~/"*) p="$HOME/${p#??}" ;; esac',
        'if [ ! -e "$p" ]; then',
        `  perl -e 'exit(!stat($ARGV[0]) && ($!{ENOENT} || $!{ENOTDIR}) ? 0 : 1)' -- "$p" >/dev/null 2>&1`,
        '  case $? in',
        '    0) echo missing; exit 0 ;;',
        '    1) echo unreadable; exit 0 ;;',
        '  esac',
        '  error=$(LC_ALL=C ls -d "$p/." 2>&1 >/dev/null)',
        '  case "$error" in',
        '    *": No such file or directory"|*": Not a directory") [ ! -e "$p" ] && echo missing || echo unreadable ;;',
        '    *) echo unreadable ;;',
        '  esac',
        '  exit 0',
        'fi',
        'r=$(realpath -- "$p" 2>/dev/null || readlink -f -- "$p" 2>/dev/null) || { echo noresolve; exit 0; }',
        'if [ ! -f "$r" ]; then echo notfile; exit 0; fi',
        's=$(wc -c < "$r") || { echo unreadable; exit 0; }',
        'h=$(realpath -- "$HOME" 2>/dev/null || printf %s "$HOME")',
        `printf 'ok\\n%s\\n%s\\n%s\\n%s\\n' "$HOME" "$h" "$r" "$s"`
    ].join('\n')
}

/** Resolves the path again and copies only if it still lands on the checked real file — a swap in between is refused. */
function copyScript(path: string, real: string, sentinel: string): string {
    return [
        `p=${shQuote(path)}`,
        'case "$p" in "~/"*) p="$HOME/${p#??}" ;; esac',
        'r=$(realpath -- "$p" 2>/dev/null || readlink -f -- "$p" 2>/dev/null) || exit 3',
        `[ "$r" = ${shQuote(real)} ] || exit 4`,
        '[ -f "$r" ] && [ ! -L "$r" ] || exit 5',
        `printf '%s\\n' ${shQuote(sentinel)}`,
        'exec cat -- "$r"'
    ].join('\n')
}
