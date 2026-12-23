import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readFileSync, readSync, renameSync, rmSync, unlinkSync } from 'fs'
import { isAbsolute, join } from 'path'
import {
    BOT_CONFIG_FILE,
    BOT_DISPLAY_NAME_MAX,
    BOT_HIDDEN_TEXT_CODE,
    BOT_PICTURE_FILE,
    BOT_PICTURE_MAX_BYTES,
    BOT_PICTURE_MAX_SIDE,
    BOT_PICTURE_SIZE,
    cleanBotDisplayName,
    readableBotProfile,
    type BotProfile
} from '../shared/bots'
import { ControlApiError } from './ControlApiService'
import { entryExists, isPlainFile, readBotConfig } from './botHomes'
import { fileMode, homeFolder, refusedHere, stage, withTidyLock } from './botMemory'

const NEW_FILE_MODE = 0o644
/** bot.json is a few keys: a larger one is not read for a name every few seconds. */
const CONFIG_READ_MAX_BYTES = 64 * 1024
/** The largest file a picture is made from. */
export const PICTURE_SOURCE_MAX_BYTES = 10 * 1024 * 1024
const PICTURE_SOURCE_MAX_SIDE = 8192
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_HEADER_BYTES = 24
const PNG_URL_PREFIX = 'data:image/png;base64,'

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

/** The shown name and the picture's version, as the bot list carries them. */
export function readBotProfile(home: string): BotProfile {
    let displayName: unknown
    const config = join(home, BOT_CONFIG_FILE)
    try {
        const entry = lstatSync(config)
        if (entry.isFile() && entry.size <= CONFIG_READ_MAX_BYTES) displayName = (JSON.parse(readFileSync(config, 'utf-8')) as { displayName?: unknown } | null)?.displayName
    } catch {
        displayName = undefined
    }
    let picture: string | undefined
    try {
        const entry = lstatSync(join(home, BOT_PICTURE_FILE))
        if (entry.isFile() && entry.size > 0 && entry.size <= BOT_PICTURE_MAX_BYTES) picture = `${Math.round(entry.mtimeMs).toString(36)}-${entry.size.toString(36)}`
    } catch {
        picture = undefined
    }
    return readableBotProfile({ displayName, picture })
}

/** `path`'s bytes when it is a plain file of at most `max`; a link is not followed. */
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

/** avatar.png's bytes when it can be drawn: a plain PNG within the limits. */
export function readBotPicture(home: string): Buffer | null {
    const png = readPlain(join(home, BOT_PICTURE_FILE), BOT_PICTURE_MAX_BYTES)
    return png && fits(png, BOT_PICTURE_MAX_SIDE) ? png : null
}

export const pngDataUrl = (png: Buffer): string => `${PNG_URL_PREFIX}${png.toString('base64')}`

function badPicture(message: string): ControlApiError {
    return new ControlApiError(400, 'bad_picture', message)
}

/** The small PNG kept for what was given: a data URL, or a file of this Mac. */
function pictureFrom(input: { picture?: unknown; picturePath?: unknown }, shrink: ShrinkPng): Buffer {
    let source: Buffer | null
    if (input.picturePath !== undefined) {
        if (typeof input.picturePath !== 'string' || !isAbsolute(input.picturePath)) throw badPicture('picturePath must be the absolute path of a PNG on this Mac.')
        source = readPlain(input.picturePath, PICTURE_SOURCE_MAX_BYTES)
        if (!source) throw badPicture(`picturePath is not a plain file of at most ${PICTURE_SOURCE_MAX_BYTES / 1024 / 1024} MB.`)
    } else {
        if (typeof input.picture !== 'string' || !input.picture.startsWith(PNG_URL_PREFIX)) throw badPicture(`picture must be a PNG as a data URL (${PNG_URL_PREFIX}…), or null to take it out.`)
        source = Buffer.from(input.picture.slice(PNG_URL_PREFIX.length), 'base64')
    }
    const size = pngSize(source)
    if (!size) throw badPicture('That is not a PNG.')
    if (size.width < 1 || size.height < 1 || size.width > PICTURE_SOURCE_MAX_SIDE || size.height > PICTURE_SOURCE_MAX_SIDE) {
        throw badPicture(`The picture is ${size.width}×${size.height}; use one up to ${PICTURE_SOURCE_MAX_SIDE}px on each side.`)
    }
    if (size.width === size.height && fits(source, BOT_PICTURE_SIZE)) return source
    const small = shrink(source, BOT_PICTURE_SIZE)
    if (!small || !fits(small, BOT_PICTURE_SIZE)) throw badPicture('That picture could not be read.')
    return small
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

/**
 * Changes how a bot is shown: `displayName` in bot.json (its other keys kept) and `avatar.png`, under the home's lock.
 * An absent key stays as it is, null takes it out. Everything given is checked before anything is written.
 */
export function saveBotProfile(home: string, input: { displayName?: unknown; picture?: unknown; picturePath?: unknown }, shrink: ShrinkPng): void {
    const { displayName, picture, picturePath } = input
    if (displayName === undefined && picture === undefined && picturePath === undefined) {
        throw new ControlApiError(400, 'bad_request', 'Give displayName, picture or picturePath.')
    }
    if (picture !== undefined && picturePath !== undefined) throw new ControlApiError(400, 'bad_request', 'Give picture or picturePath, not both.')
    if (displayName !== undefined && displayName !== null && typeof displayName !== 'string') throw new ControlApiError(400, 'bad_request', 'displayName must be a string, or null to take it out.')
    const title = cleanBotDisplayName(displayName)
    if (Array.from(title).length > BOT_DISPLAY_NAME_MAX) throw new ControlApiError(400, 'too_long', `displayName is limited to ${BOT_DISPLAY_NAME_MAX} characters.`)
    const png = picturePath === undefined && (picture === undefined || picture === null) ? null : pictureFrom(input, shrink)

    withTidyLock(home, () => {
        const picturePlace = join(home, BOT_PICTURE_FILE)
        if ((png || picture === null) && entryExists(picturePlace) && !isPlainFile(picturePlace)) throw refusedHere(picturePlace)
        if (displayName !== undefined) {
            const now = readBotConfig(home)
            if ('fixed' in now) {
                if (now.fixed === 'hidden') throw new ControlApiError(409, BOT_HIDDEN_TEXT_CODE, 'bot.json holds a hidden value — change displayName there in an editor.')
                throw new ControlApiError(409, 'not_editable', 'bot.json is a link or not a JSON object — nothing was saved.')
            }
            const { displayName: before, ...rest } = now.config
            if (title !== (before ?? '')) putInHome(home, BOT_CONFIG_FILE, `${JSON.stringify(title ? { ...now.config, displayName: title } : rest, null, 2)}\n`)
        }
        if (png) putInHome(home, BOT_PICTURE_FILE, png)
        else if (picture === null && entryExists(picturePlace)) unlinkSync(picturePlace)
    })
}
