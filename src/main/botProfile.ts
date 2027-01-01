import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readFileSync, readSync, renameSync, rmSync, unlinkSync } from 'fs'
import { isAbsolute, join } from 'path'
import {
    BOT_CONFIG_FILE,
    BOT_DISPLAY_NAME_MAX,
    BOT_HIDDEN_TEXT_CODE,
    BOT_GIF_MAX_BYTES,
    BOT_PICTURE_MAX_BYTES,
    BOT_PICTURE_FILES,
    BOT_PICTURE_MAX_SIDE,
    BOT_PICTURE_SIZE,
    BOT_PICTURE_SOURCE_MAX_BYTES,
    botGifProblem,
    cleanBotDisplayName,
    readableBotProfile,
    type BotPictureKind,
    type BotPictureView,
    type BotProfile
} from '../shared/bots'
import { gifShape, isGif } from '../shared/gif'
import { ControlApiError } from './ControlApiService'
import { entryExists, isPlainFile, readBotConfig } from './botHomes'
import { fileMode, homeFolder, refusedHere, stage, withTidyLock } from './botMemory'
import { FileNotOpenedError, namedFiles, type NamedFiles } from './namedFiles'

const NEW_FILE_MODE = 0o644
/** bot.json is a few keys: a larger one is not read for a name every few seconds. */
const CONFIG_READ_MAX_BYTES = 64 * 1024
const PICTURE_SOURCE_MAX_SIDE = 8192
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_HEADER_BYTES = 24
const IMAGE_URL = /^data:image\/[a-z0-9.+-]+;base64,(?=[A-Za-z0-9+/])/
const KINDS = Object.keys(BOT_PICTURE_FILES) as BotPictureKind[]
const KEPT_MAX_BYTES: Record<BotPictureKind, number> = { png: BOT_PICTURE_MAX_BYTES, gif: BOT_GIF_MAX_BYTES }

/** A PNG cut to a centred square of `size` pixels, or null when it cannot be decoded. */
export type ShrinkPng = (png: Buffer, size: number) => Buffer | null

/** Width and height from the header alone, so a file that would decode to gigabytes never reaches a decoder. */
export function pngSize(bytes: Buffer): { width: number; height: number } | null {
    if (bytes.length < PNG_HEADER_BYTES || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString('latin1', 12, 16) !== 'IHDR') return null
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

const fits = (png: Buffer, side: number): boolean => {
    const size = pngSize(png)
    return size !== null && size.width > 0 && size.height > 0 && size.width <= side && size.height <= side && png.length <= BOT_PICTURE_MAX_BYTES
}

/** Told by the bytes, whatever the file or the URL calls itself. */
function kindOf(bytes: Buffer): BotPictureKind | null {
    return isGif(bytes) ? 'gif' : pngSize(bytes) ? 'png' : null
}

const drawable = (bytes: Buffer, kind: BotPictureKind | null): kind is BotPictureKind =>
    kind === 'gif' ? botGifProblem(bytes) === null : kind === 'png' && fits(bytes, BOT_PICTURE_MAX_SIDE)

/** The home's picture file: the newer, if someone put both there by hand. */
function pictureEntry(home: string): { file: string; mtimeMs: number; size: number } | null {
    const found = KINDS.flatMap((kind) => {
        try {
            const file = join(home, BOT_PICTURE_FILES[kind])
            const entry = lstatSync(file)
            return entry.isFile() && entry.size > 0 && entry.size <= KEPT_MAX_BYTES[kind] ? [{ file, mtimeMs: entry.mtimeMs, size: entry.size }] : []
        } catch {
            return []
        }
    })
    return found.sort((a, b) => b.mtimeMs - a.mtimeMs)[0] ?? null
}

/** What bot.json has as the shown name, as it is there. */
export function readBotDisplayName(home: string): unknown {
    const config = join(home, BOT_CONFIG_FILE)
    try {
        const entry = lstatSync(config)
        return entry.isFile() && entry.size <= CONFIG_READ_MAX_BYTES ? (JSON.parse(readFileSync(config, 'utf-8')) as { displayName?: unknown } | null)?.displayName : undefined
    } catch {
        return undefined
    }
}

/** The shown name and the picture's version, as the bot list carries them. */
export function readBotProfile(home: string): BotProfile {
    const entry = pictureEntry(home)
    const picture = entry ? `${Math.round(entry.mtimeMs).toString(36)}-${entry.size.toString(36)}` : undefined
    return readableBotProfile({ displayName: readBotDisplayName(home), picture })
}

/** `path`'s bytes, a file in a bot's home, when it is a plain one of at most `max`; a link is not followed. */
function readPlain(path: string, max: number): Buffer | null {
    let fd: number
    try {
        fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
    } catch {
        return null
    }
    try {
        const stat = fstatSync(fd)
        if (!stat.isFile() || stat.size > max) return null
        const bytes = Buffer.alloc(stat.size)
        return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, 0))
    } catch {
        return null
    } finally {
        closeSync(fd)
    }
}

export interface BotPictureBytes {
    bytes: Buffer
    kind: BotPictureKind
}

/** The home's picture when it can be drawn: a plain PNG or GIF within the limits. */
export function readBotPicture(home: string): BotPictureBytes | null {
    const entry = pictureEntry(home)
    const bytes = entry && readPlain(entry.file, BOT_GIF_MAX_BYTES)
    if (!bytes) return null
    const kind = kindOf(bytes)
    return drawable(bytes, kind) ? { bytes, kind } : null
}

/** The picture with what it is, for the API. */
export function botPictureView(home: string): (BotPictureView & { bytesOf: Buffer }) | null {
    const read = readBotPicture(home)
    const file = pictureEntry(home)?.file
    const revision = readBotProfile(home).picture
    if (!read || !file || !revision) return null
    const shape = read.kind === 'gif' ? gifShape(read.bytes)! : { ...pngSize(read.bytes)!, frames: 1 }
    return { revision, type: read.kind, ...shape, bytes: read.bytes.length, file, bytesOf: read.bytes }
}

export const pictureDataUrl = ({ bytes, kind }: BotPictureBytes): string => `data:image/${kind};base64,${bytes.toString('base64')}`

/** A picture another Mac answered, checked as this Mac's own are; null when it would not be drawn. */
export function checkedPictureUrl(value: unknown): string | null {
    const bytes = typeof value === 'string' ? bytesOfUrl(value) : null
    if (!bytes) return null
    const kind = kindOf(bytes)
    return drawable(bytes, kind) ? pictureDataUrl({ bytes, kind }) : null
}

function bytesOfUrl(url: string): Buffer | null {
    const head = IMAGE_URL.exec(url)
    if (!head || url.length > (BOT_PICTURE_SOURCE_MAX_BYTES * 4) / 3 + 64) return null
    return Buffer.from(url.slice(head[0].length), 'base64')
}

function badPicture(message: string): ControlApiError {
    return new ControlApiError(400, 'bad_picture', message)
}

async function namedPicture(path: unknown, files: NamedFiles): Promise<Buffer> {
    if (typeof path !== 'string' || !isAbsolute(path)) throw badPicture('picturePath must be the absolute path of a PNG or a GIF on this Mac.')
    const file = await files.read({ path, most: BOT_PICTURE_SOURCE_MAX_BYTES, links: false }).catch((error) => {
        if (error instanceof FileNotOpenedError) throw new ControlApiError(409, error.code, `picturePath ${error.why}. Nothing was changed.`)
        return null
    })
    if (file?.kind !== 'file') throw badPicture(`picturePath is not a plain file of at most ${BOT_PICTURE_SOURCE_MAX_BYTES / 1024 / 1024} MB.`)
    return file.bytes
}

function pictureOfUrl(picture: unknown): Buffer {
    const source = typeof picture === 'string' ? bytesOfUrl(picture) : null
    if (!source) throw badPicture(`picture must be a PNG or a GIF as a data URL (data:image/png;base64,… · data:image/gif;base64,…) of at most ${BOT_PICTURE_SOURCE_MAX_BYTES / 1024 / 1024} MB, or null to take it out.`)
    return source
}

/** What is kept for what was given: a small PNG, or the GIF as it came. */
function pictureFrom(source: Buffer, shrink: ShrinkPng): BotPictureBytes {
    if (isGif(source)) {
        const problem = botGifProblem(source)
        if (problem) throw badPicture(problem)
        return { bytes: source, kind: 'gif' }
    }
    const size = pngSize(source)
    if (!size) throw badPicture('That is neither a PNG nor a GIF — its first bytes say so, whatever its name.')
    if (size.width < 1 || size.height < 1 || size.width > PICTURE_SOURCE_MAX_SIDE || size.height > PICTURE_SOURCE_MAX_SIDE) {
        throw badPicture(`The picture is ${size.width}×${size.height}; use one up to ${PICTURE_SOURCE_MAX_SIDE}px on each side.`)
    }
    if (size.width === size.height && fits(source, BOT_PICTURE_SIZE)) return { bytes: source, kind: 'png' }
    const small = shrink(source, BOT_PICTURE_SIZE)
    if (!small || !fits(small, BOT_PICTURE_SIZE)) throw badPicture('That picture could not be read.')
    return { bytes: small, kind: 'png' }
}

function putInHome(home: string, file: string, body: string | Buffer): void {
    const path = join(home, file)
    if (entryExists(path) && !isPlainFile(path)) throw refusedHere(path)
    const temp = stage(homeFolder(home, '', false), body, fileMode(path, NEW_FILE_MODE))
    try {
        renameSync(temp, path)
    } finally {
        rmSync(temp, { force: true })
    }
}

export interface BotProfileInput {
    displayName?: unknown
    picture?: unknown
    picturePath?: unknown
}

/** A checked change: an absent key stays as it is, '' and null take it out. */
export interface BotProfileChange {
    displayName?: string
    picture?: BotPictureBytes | null
}

/** Checks everything given, and reads the picture's file, before a home is touched or its lock taken. */
export async function checkedBotProfile(input: BotProfileInput, shrink: ShrinkPng, files: NamedFiles = namedFiles): Promise<BotProfileChange> {
    const { displayName, picture, picturePath } = input
    if (displayName === undefined && picture === undefined && picturePath === undefined) {
        throw new ControlApiError(400, 'bad_request', 'Give displayName, picture or picturePath.')
    }
    if (picture !== undefined && picturePath !== undefined) throw new ControlApiError(400, 'bad_request', 'Give picture or picturePath, not both.')
    if (displayName !== undefined && displayName !== null && typeof displayName !== 'string') throw new ControlApiError(400, 'bad_request', 'displayName must be a string, or null to take it out.')
    const title = cleanBotDisplayName(displayName)
    if (Array.from(title).length > BOT_DISPLAY_NAME_MAX) throw new ControlApiError(400, 'too_long', `displayName is limited to ${BOT_DISPLAY_NAME_MAX} characters.`)
    const change: BotProfileChange = displayName === undefined ? {} : { displayName: title }
    if (picturePath !== undefined) change.picture = pictureFrom(await namedPicture(picturePath, files), shrink)
    else if (picture !== undefined) change.picture = picture === null ? null : pictureFrom(pictureOfUrl(picture), shrink)
    return change
}

/** Changes how a bot is shown: `displayName` in bot.json (its other keys kept) and its picture, under the home's lock. */
export function saveBotProfile(home: string, { displayName: title, picture }: BotProfileChange): void {
    withTidyLock(home, () => {
        const places = KINDS.map((kind) => ({ kind, path: join(home, BOT_PICTURE_FILES[kind]) }))
        if (picture !== undefined) {
            for (const { path } of places) if (entryExists(path) && !isPlainFile(path)) throw refusedHere(path)
        }
        if (title !== undefined) {
            const now = readBotConfig(home)
            if ('fixed' in now) {
                if (now.fixed === 'hidden') throw new ControlApiError(409, BOT_HIDDEN_TEXT_CODE, 'bot.json holds a hidden value — change displayName there in an editor.')
                throw new ControlApiError(409, 'not_editable', 'bot.json is a link or not a JSON object in UTF-8 — nothing was saved.')
            }
            const { displayName: before, ...rest } = now.config
            if (title !== (before ?? '')) putInHome(home, BOT_CONFIG_FILE, `${JSON.stringify(title ? { ...now.config, displayName: title } : rest, null, 2)}\n`)
        }
        if (picture) putInHome(home, BOT_PICTURE_FILES[picture.kind], picture.bytes)
        if (picture !== undefined) {
            for (const { kind, path } of places) if (kind !== picture?.kind && entryExists(path)) unlinkSync(path)
        }
    })
}
