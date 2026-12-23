/** A small GIF89a writer for the tests: indexed frames of one palette, looping for ever. */
export interface GifFrames {
    width: number
    height: number
    palette: Array<[number, number, number]>
    frames: Uint8Array[]
    delayMs: number
}

function lzw(pixels: Uint8Array, minBits: number): number[] {
    const clear = 1 << minBits
    const out: number[] = []
    let buffer = 0
    let held = 0
    let bits = minBits + 1
    const emit = (code: number): void => {
        buffer |= code << held
        held += bits
        while (held >= 8) {
            out.push(buffer & 255)
            buffer >>>= 8
            held -= 8
        }
    }
    let table = new Map<number, number>()
    let next = clear + 2
    emit(clear)
    let prefix = pixels[0]
    for (let i = 1; i < pixels.length; i++) {
        const key = prefix * 256 + pixels[i]
        const known = table.get(key)
        if (known !== undefined) {
            prefix = known
            continue
        }
        emit(prefix)
        if (next < 4096) {
            table.set(key, next)
            if (next === 1 << bits) bits += 1
            next += 1
        } else {
            emit(clear)
            table = new Map()
            next = clear + 2
            bits = minBits + 1
        }
        prefix = pixels[i]
    }
    emit(prefix)
    emit(clear + 1)
    if (held > 0) out.push(buffer & 255)
    return out
}

export function writeGif({ width, height, palette, frames, delayMs }: GifFrames): Buffer {
    const tableBits = Math.max(2, Math.ceil(Math.log2(palette.length)))
    const u16 = (n: number): number[] => [n & 255, n >> 8]
    const colours = Array.from({ length: 1 << tableBits }, (_, i) => palette[i] ?? [0, 0, 0]).flat()
    const parts: Buffer[] = [Buffer.from([...Buffer.from('GIF89a'), ...u16(width), ...u16(height), 0x80 | (tableBits - 1), 0, 0, ...colours, 0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0])]
    for (const pixels of frames) {
        parts.push(Buffer.from([0x21, 0xf9, 4, 0, ...u16(Math.round(delayMs / 10)), 0, 0, 0x2c, 0, 0, 0, 0, ...u16(width), ...u16(height), 0, tableBits]))
        const data = lzw(pixels, tableBits)
        for (let at = 0; at < data.length; at += 255) {
            const block = data.slice(at, at + 255)
            parts.push(Buffer.from([block.length, ...block]))
        }
        parts.push(Buffer.from([0]))
    }
    return Buffer.concat([...parts, Buffer.from([0x3b])])
}

/** `event`'s drawn face, blinking and bobbing: nobody's likeness. */
export function faceGif({ size = 192, frames = 12, delayMs = 100 } = {}): Buffer {
    const palette: GifFrames['palette'] = [[245, 158, 11], [255, 247, 237], [31, 41, 55], [239, 68, 68]]
    const draw = (step: number): Uint8Array => {
        const lift = Math.sin((step / frames) * Math.PI * 2) * 7
        const shut = step % frames >= frames - 2
        const pixels = new Uint8Array(size * size)
        for (let py = 0; py < size; py++) {
            for (let px = 0; px < size; px++) {
                const x = (px * 96) / size
                const y = (py * 96) / size - lift
                let colour = 0
                if (y > 4 && y < 26 && Math.abs(x - 48) < ((y - 4) * 14) / 22) colour = 3
                if (Math.hypot(x - 48, y - 50) < 28) colour = 1
                for (const eye of [38, 58]) if (shut ? Math.abs(x - eye) < 5 && Math.abs(y - 47) < 1.3 : Math.hypot(x - eye, y - 47) < 4.2) colour = 2
                if (y > 55 && Math.abs(Math.hypot(x - 48, y - 50) - 14) < 2) colour = 2
                pixels[py * size + px] = colour
            }
        }
        return pixels
    }
    return writeGif({ width: size, height: size, palette, frames: Array.from({ length: frames }, (_, i) => draw(i)), delayMs })
}

/** Noise that hardly compresses: the most work per frame for its size. */
export function noiseGif(size: number, frames: number, delayMs: number, colours = 4): Buffer {
    let seed = 7
    const noise = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16
    const palette = Array.from({ length: colours }, (_, i): [number, number, number] => [(i * 71) % 256, (i * 151) % 256, (i * 211) % 256])
    return writeGif({ width: size, height: size, palette, frames: Array.from({ length: frames }, () => Uint8Array.from({ length: size * size }, () => noise() % colours)), delayMs })
}
