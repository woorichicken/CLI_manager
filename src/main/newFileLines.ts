import { constants, promises as fs } from 'fs'
import { join } from 'path'

const FILES_AT_ONCE = 4
const CHUNK_BYTES = 1024 * 1024
/** Node reads no larger file whole; what is larger was never counted. */
const MOST_BYTES = 2 ** 31 - 1
/** Nothing opened or read for this long: the rest is left at zero, like a file that cannot be read. */
const STILL_MS = 10_000
const LONGEST_MS = 50_000
const NEW_LINE = 0x0a

export interface NewFileLines {
    additions: number
    binary: boolean
}

const UNREAD: NewFileLines = { additions: 0, binary: false }

async function linesOf(path: string, onProgress: () => void): Promise<NewFileLines> {
    const file = await fs.open(path, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
        onProgress()
        const stat = await file.stat()
        if (!stat.isFile() || stat.size > MOST_BYTES) return UNREAD
        const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, stat.size + 1))
        let additions = 1
        for (;;) {
            const { bytesRead } = await file.read(chunk, 0, chunk.length, null)
            onProgress()
            if (bytesRead === 0) return { additions, binary: false }
            const bytes = chunk.subarray(0, bytesRead)
            if (bytes.includes(0)) return { additions: 0, binary: true }
            for (let at = bytes.indexOf(NEW_LINE); at >= 0; at = bytes.indexOf(NEW_LINE, at + 1)) additions++
        }
    } finally {
        await file.close()
    }
}

/** How many lines each new file adds, in the order they were named. */
export async function newFileLines({ folder, files, stillMs = STILL_MS }: { folder: string; files: string[]; stillMs?: number }): Promise<NewFileLines[]> {
    const counted = files.map(() => UNREAD)
    const start = Date.now()
    let movedAt = start
    let next = 0
    const count = async (): Promise<void> => {
        while (next < files.length) {
            const at = next++
            await linesOf(join(folder, files[at]), () => (movedAt = Date.now())).then((lines) => (counted[at] = lines), () => undefined)
        }
    }
    let look: ReturnType<typeof setInterval>
    const stuck = new Promise<void>((resolve) => {
        look = setInterval(() => {
            const now = Date.now()
            if (now - movedAt > stillMs || now - start > LONGEST_MS) resolve()
        }, Math.min(1000, stillMs / 4))
    })
    await Promise.race([Promise.all(Array.from({ length: FILES_AT_ONCE }, count)), stuck])
    clearInterval(look!)
    next = files.length
    return [...counted]
}
