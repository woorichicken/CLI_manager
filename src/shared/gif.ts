/** What a GIF holds, read from its blocks without decoding a picture (GIF89a specification). */
export interface GifShape {
    width: number
    height: number
    frames: number
}

const HEADER_BYTES = 13
const EXTENSION = 0x21
const IMAGE = 0x2c
const TRAILER = 0x3b

export function isGif(bytes: Uint8Array): boolean {
    return bytes.length >= 6 && /^GIF8[79]a$/.test(String.fromCharCode(...bytes.subarray(0, 6)))
}

const colourTableBytes = (flags: number): number => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0)

/** Null when it is not a GIF, holds no frame, or stops in the middle of one. */
export function gifShape(bytes: Uint8Array): GifShape | null {
    if (!isGif(bytes) || bytes.length < HEADER_BYTES) return null
    const u16 = (at: number): number => bytes[at] | (bytes[at + 1] << 8)
    let width = u16(6)
    let height = u16(8)
    let at = HEADER_BYTES + colourTableBytes(bytes[10])
    let frames = 0
    /** Past the data sub-blocks at `at`, or -1 when the file ends inside them. */
    const pastBlocks = (): number => {
        while (at < bytes.length) {
            const size = bytes[at++]
            if (size === 0) return at
            at += size
        }
        return -1
    }
    while (at < bytes.length) {
        const kind = bytes[at++]
        if (kind === TRAILER) break
        if (kind === EXTENSION) {
            at += 1
            if (pastBlocks() < 0) return null
        } else if (kind === IMAGE) {
            if (at + 9 >= bytes.length) return null
            // a browser grows the picture to hold a frame that reaches past the size in the header
            width = Math.max(width, u16(at) + u16(at + 4))
            height = Math.max(height, u16(at + 2) + u16(at + 6))
            at += 9 + colourTableBytes(bytes[at + 8]) + 1
            if (pastBlocks() < 0) return null
            frames += 1
        } else return null
    }
    return frames > 0 && width > 0 && height > 0 ? { width, height, frames } : null
}
