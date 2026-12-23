import fs from 'fs'
import path from 'path'

/** A line of ours, whole: nothing else in the file is ever read as one, whatever a person's comment says. */
const OURS = /^restrict,pty,command="[^"\n]*" ssh-ed25519 [A-Za-z0-9+/=]+ climanager-group:[A-Za-z0-9-]+:[A-Za-z0-9-]+$/
const MAX_BYTES = 1024 * 1024
const TRIES = 5

export class KeysFileError extends Error {}

/** The file's bytes with our lines gone. What is left is what the person had, to the byte. */
export function withoutOurs(bytes: Buffer): Buffer {
    // latin1 keeps every byte as one character, whatever the file is written in
    let text = bytes.toString('latin1')
    for (let from = 0; from <= text.length;) {
        const end = text.indexOf('\n', from)
        const line = text.slice(from, end < 0 ? text.length : end)
        if (!OURS.test(line)) {
            if (end < 0) break
            from = end + 1
            continue
        }
        // the last line without its newline: the one before it was put there with ours
        if (end < 0) {
            text = text.slice(0, Math.max(0, from - 1))
            break
        }
        text = text.slice(0, from) + text.slice(end + 1)
    }
    return Buffer.from(text, 'latin1')
}

/** The person's bytes, then our lines. A file that did not end in a newline does not end in one after ours either. */
export function withOurs(bytes: Buffer, lines: readonly string[]): Buffer {
    const theirs = withoutOurs(bytes)
    if (!lines.length) return theirs
    const open = theirs.length > 0 && theirs[theirs.length - 1] !== 0x0a
    const ours = open ? `\n${lines.join('\n')}` : `${lines.join('\n')}\n`
    return Buffer.concat([theirs, Buffer.from(ours, 'latin1')])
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
        if (stat.size > MAX_BYTES) throw new KeysFileError('it is too large')
        const bytes = fs.readFileSync(handle)
        if (bytes.length !== stat.size) throw new KeysFileError('it changed while it was read')
        if (bytes.includes(0)) throw new KeysFileError('it is not a text file')
        return { bytes, stat }
    } finally {
        fs.closeSync(handle)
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
        const temp = path.join(dir, `.authorized_keys.climanager.${process.pid}`)
        try {
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 })
            const mode = before.stat ? before.stat.mode & 0o777 : 0o600
            const out = fs.openSync(temp, 'w', mode)
            try {
                fs.writeFileSync(out, next)
                fs.fchmodSync(out, mode)
                fs.fsyncSync(out)
            } finally {
                fs.closeSync(out)
            }
            if (same(before, readWhole(real))) {
                fs.renameSync(temp, real)
                return true
            }
        } catch (error) {
            if (error instanceof KeysFileError) throw error
            throw new KeysFileError(`it cannot be written (${(error as NodeJS.ErrnoException).code ?? 'error'})`)
        } finally {
            fs.rmSync(temp, { force: true })
        }
        if (tries >= TRIES) throw new KeysFileError('it keeps changing')
    }
}
