import { mkdirSync, writeFileSync } from 'fs'
import { lstat, readFile, realpath } from 'fs/promises'
import os from 'os'
import { extname, join, sep } from 'path'
import { randomBytes } from 'crypto'
import type { AttachResult } from '../shared/conversation'
import { MAX_ATTACH_BYTES } from '../shared/conversation'

/**
 * Stores a file the chat attached that has no path of its own (a picture pasted from the
 * clipboard), so the message can name it as `@path` for the agent to read.
 *
 * The stored name is ASCII: macOS hands a Korean name in NFD (decomposed jamo), and an agent's
 * `@path` mention ends at a space — `<time>-<random>.<ext>` survives both. The original name is
 * only for the person, who sees it on the tile; it is not needed to read the file.
 */
const SAFE_EXTENSION = /^[a-z0-9]{1,8}$/

export function saveChatAttachment(root: string, name: string, bytes: unknown): AttachResult {
    const view = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : ArrayBuffer.isView(bytes) ? bytes : null
    const data = view ? new Uint8Array(view.buffer, view.byteOffset, view.byteLength) : null
    if (!data) return { status: 'rejected', reason: 'unreadable', message: 'The file could not be read.' }
    if (data.byteLength > MAX_ATTACH_BYTES) {
        return { status: 'rejected', reason: 'too_large', message: `Files are limited to ${MAX_ATTACH_BYTES / 1024 / 1024} MB.` }
    }
    const extension = name.normalize('NFC').split('.').pop()?.toLowerCase() ?? ''
    const day = new Date().toISOString().slice(0, 10)
    const folder = join(root, day)
    const file = join(folder, `${Date.now()}-${randomBytes(4).toString('hex')}${SAFE_EXTENSION.test(extension) && extension !== name.toLowerCase() ? `.${extension}` : ''}`)
    try {
        mkdirSync(folder, { recursive: true })
        writeFileSync(file, data)
    } catch (error) {
        return { status: 'rejected', reason: 'unreadable', message: `Could not store the file: ${error instanceof Error ? error.message : String(error)}` }
    }
    return { status: 'attached', path: file }
}

/** Where the chat stores attached files without a path of their own (index.ts and the phone save there). */
export function chatAttachmentRoot(): string {
    return join(os.tmpdir(), 'climanager-chat')
}

/** Pictures the chat draws in a bubble — what Chromium shows (HEIC and TIFF stay a chip). */
const DRAWN_IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }

/**
 * A stored attachment as a data: URL, or null (1c521ddd). Only a regular picture file whose real path is
 * under the attachments folder — a link out of it, `..`, another folder or a big file reads nothing.
 * The caller checks that the conversation names it.
 */
export async function readChatAttachmentImage(root: string, path: string): Promise<string | null> {
    const type = DRAWN_IMAGE_TYPES[extname(path).slice(1).toLowerCase()]
    if (!type || !path.startsWith('/')) return null
    try {
        const [base, real] = await Promise.all([realpath(root), realpath(path)])
        if (!real.startsWith(base + sep)) return null
        const info = await lstat(real)
        if (!info.isFile() || info.size === 0 || info.size > MAX_ATTACH_BYTES) return null
        return `data:${type};base64,${(await readFile(real)).toString('base64')}`
    } catch {
        return null
    }
}
