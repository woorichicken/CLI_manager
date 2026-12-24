import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'

/** A line of ours, whole: nothing else in the file is ever read as one, whatever a person's comment says. */
const OURS = /^restrict,pty,command="[^"\n]*" ssh-ed25519 [A-Za-z0-9+/=]+ climanager-group:[A-Za-z0-9-]+:[A-Za-z0-9-]+(?:\+([0-9a-f]{12}))?\r?$/
const MAX_BYTES = 1024 * 1024
const TRIES = 5

export class KeysFileError extends Error {}

/** Which line a text ends with, whether or not a newline follows it. */
function endMark(text: string): string {
    const last = text.replace(/\r?\n?$/, '')
    return createHash('sha256').update(last.slice(last.lastIndexOf('\n') + 1), 'latin1').digest('hex').slice(0, 12)
}

/** The file's bytes with our lines gone. What is left is what the person had, to the byte. */
export function withoutOurs(bytes: Buffer): Buffer {
    // latin1 keeps every byte as one character, whatever the file is written in
    let text = bytes.toString('latin1')
    let endAdded = false
    for (let from = 0; from < text.length;) {
        const end = text.indexOf('\n', from)
        const next = end < 0 ? text.length : end + 1
        const ours = OURS.exec(text.slice(from, end < 0 ? next : end))
        if (!ours) {
            endAdded = false
            from = next
            continue
        }
        if (ours[1]) endAdded = endMark(text.slice(0, from)) === ours[1]
        text = text.slice(0, from) + text.slice(next)
    }
    // `+` and a mark: that line of the person's had no newline, and the one after it is ours. Any other line there now keeps its own.
    return Buffer.from(endAdded && text.endsWith('\n') ? text.slice(0, -1) : text, 'latin1')
}

/** The person's bytes, then our lines, always whole ones: what another program appends starts a line of its own. */
export function withOurs(bytes: Buffer, lines: readonly string[]): Buffer {
    const theirs = withoutOurs(bytes)
    if (!lines.length) return theirs
    const open = theirs.length > 0 && theirs[theirs.length - 1] !== 0x0a
    return Buffer.concat([theirs, Buffer.from(open ? `\n${lines[0]}+${endMark(theirs.toString('latin1'))}\n${lines.slice(1).map((line) => `${line}\n`).join('')}` : `${lines.join('\n')}\n`, 'latin1')])
}

interface Whole {
    bytes: Buffer
    stat: fs.Stats | null
}

function readWhole(file: string): Whole {
    let handle: number
    try {
        handle = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { bytes: Buffer.alloc(0), stat: null }
        throw new KeysFileError(`it cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'})`)
    }
    try {
        const stat = fs.fstatSync(handle)
        if (!stat.isFile()) throw new KeysFileError('it is not a file')
        if (process.getuid && stat.uid !== process.getuid()) throw new KeysFileError('it belongs to another user')
        if (stat.nlink > 1) throw new KeysFileError('it is one file under two names, and would be two after it')
        if (stat.size > MAX_BYTES) throw new KeysFileError('it is too large')
        const bytes = fs.readFileSync(handle)
        if (bytes.length !== stat.size) throw new KeysFileError('it changed while it was read')
        if (bytes.includes(0)) throw new KeysFileError('it is not a text file')
        return { bytes, stat }
    } finally {
        fs.closeSync(handle)
    }
}

/** The copy has the ACL of the file, which may forbid even removing it: it must not stay behind in the person's folder. */
function removeCopy(folder: string): void {
    try {
        fs.rmSync(folder, { recursive: true, force: true })
    } catch {
        try {
            execFileSync('/bin/chmod', ['-R', '-N', folder], { stdio: 'ignore', timeout: 10_000 })
            fs.rmSync(folder, { recursive: true, force: true })
        } catch (error) {
            console.warn('[group] a copy of ~/.ssh/authorized_keys could not be removed:', error)
        }
    }
}

const same = (a: Whole, b: Whole): boolean => a.stat?.ino === b.stat?.ino && a.stat?.mtimeMs === b.stat?.mtimeMs && a.bytes.equals(b.bytes)

/**
 * Makes our lines in `~/.ssh/authorized_keys` exactly `lines`. Lines the person wrote are not touched; a file that cannot
 * be read whole is left alone and thrown about. Written beside and renamed, so sshd never reads half of it, and only when
 * it is still what was read: an editor or another program may be at it too.
 */
export function setOurLines(file: string, lines: readonly string[]): boolean {
    if (lines.some((line) => !OURS.test(line))) throw new KeysFileError('a line of ours is not one')
    for (let tries = 0; ; tries++) {
        let real = file
        try {
            // a link kept in a dotfiles folder stays a link
            real = fs.realpathSync(file)
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            if (code !== 'ENOENT') throw new KeysFileError(`it cannot be read (${code ?? 'error'})`)
            if (fs.lstatSync(file, { throwIfNoEntry: false })) throw new KeysFileError('it is a link to nothing')
        }
        const before = readWhole(real)
        const next = withOurs(before.bytes, lines)
        if (next.equals(before.bytes)) return false
        const dir = path.dirname(real)
        let temp: string | null = null
        try {
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 })
            // a folder of its own: nobody can have put a link where the new file goes
            temp = fs.mkdtempSync(path.join(dir, '.climanager-keys-'))
            const copy = path.join(temp, 'authorized_keys')
            if (before.stat) {
                fs.accessSync(real, fs.constants.W_OK)
                // with its owner, mode, ACL and extended attributes, which Node's copy leaves behind
                execFileSync('/bin/cp', ['-p', real, copy], { stdio: 'ignore', timeout: 10_000 })
            }
            const out = fs.openSync(copy, before.stat ? 'r+' : 'wx', 0o600)
            try {
                fs.ftruncateSync(out)
                fs.writeFileSync(out, next)
                fs.fsyncSync(out)
            } finally {
                fs.closeSync(out)
            }
            if (same(before, readWhole(real))) {
                fs.renameSync(copy, real)
                return true
            }
        } catch (error) {
            if (error instanceof KeysFileError) throw error
            throw new KeysFileError(`it cannot be written (${(error as NodeJS.ErrnoException).code ?? 'error'})`)
        } finally {
            if (temp) removeCopy(temp)
        }
        if (tries >= TRIES) throw new KeysFileError('it keeps changing')
    }
}
