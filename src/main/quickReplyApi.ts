import { createHash } from 'crypto'
import {
    cleanQuickReplies,
    DEFAULT_QUICK_REPLIES,
    MAX_QUICK_REPLIES,
    QUICK_REPLY_COLORS,
    quickReplyColorOf,
    type ChatPreferences,
    type QuickReplyColor
} from '../shared/conversation'

const MAX_REPLY_TEXT = 2000
const ID_LENGTH = 12

type Checked<T> = { ok: true; value: T } | { ok: false; message: string }

export interface QuickReplyRefusal {
    ok: false
    status: number
    code: 'bad_request' | 'quick_reply_not_found' | 'quick_reply_exists' | 'quick_replies_full'
    message: string
}

export interface ApiQuickReply {
    /** Made from the text: the same reply has the same id on every Mac, and a new text gets a new id. */
    id: string
    text: string
    color: QuickReplyColor | null
}

export interface ApiQuickReplies {
    quickReplies: ApiQuickReply[]
    /** Settings › Chat «Quick replies»: the chips over this Mac's empty message box. */
    shownInChat: boolean
    /** A list is saved on this Mac, so its phones show the chips unless told not to on the phone. */
    shownOnPhones: boolean
    max: number
}

/** The `chat` fields a change saves, as `PATCH /v1/settings` takes them (null: unset). */
export type QuickReplyPatch = { quickReplies: string[] | null; quickReplyColors: Record<string, QuickReplyColor> | null }
export type QuickReplyChange = { ok: true; patch: QuickReplyPatch; id: string | null } | QuickReplyRefusal

export function quickReplyId(text: string): string {
    return createHash('sha256').update(text).digest('hex').slice(0, ID_LENGTH)
}

/** A blank text is `undefined`: a list leaves it out, as Settings › Chat does with an empty row. */
export function checkQuickReplyText(value: unknown): Checked<string | undefined> {
    if (typeof value !== 'string') return { ok: false, message: 'must be a string' }
    if (/[\r\n\0]/.test(value)) return { ok: false, message: 'must be one line' }
    const text = value.trim()
    if (text.length > MAX_REPLY_TEXT) return { ok: false, message: `must be at most ${MAX_REPLY_TEXT} characters` }
    return { ok: true, value: text || undefined }
}

export function checkQuickReplyColor(value: unknown): Checked<QuickReplyColor | null> {
    if (value === null) return { ok: true, value: null }
    const color = QUICK_REPLY_COLORS.find((known) => known === value)
    return color ? { ok: true, value: color } : { ok: false, message: `must be one of ${QUICK_REPLY_COLORS.join(', ')}, or null for none` }
}

export function tooManyQuickReplies(count: number): string | null {
    return count > MAX_QUICK_REPLIES ? `must have at most ${MAX_QUICK_REPLIES} replies` : null
}

function rowsOf(chat: ChatPreferences | undefined): ApiQuickReply[] {
    return cleanQuickReplies(chat?.quickReplies ?? DEFAULT_QUICK_REPLIES).map((text) => ({
        id: quickReplyId(text),
        text,
        color: quickReplyColorOf(chat?.quickReplyColors, text) ?? null
    }))
}

export function quickRepliesView(chat: ChatPreferences | undefined): ApiQuickReplies {
    return {
        quickReplies: rowsOf(chat),
        shownInChat: chat?.showQuickReplies === true,
        shownOnPhones: cleanQuickReplies(chat?.quickReplies ?? []).length > 0,
        max: MAX_QUICK_REPLIES
    }
}

const refuse = (status: number, code: QuickReplyRefusal['code'], message: string): QuickReplyRefusal => ({ ok: false, status, code, message })

interface Fields {
    text?: string
    color?: QuickReplyColor | null
    index?: number
}

function readFields(body: unknown, lastIndex: number): { ok: true; fields: Fields } | QuickReplyRefusal {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse(400, 'bad_request', 'Send an object, e.g. { "text": "continue", "color": "green" }.')
    const fields: Fields = {}
    for (const [name, value] of Object.entries(body)) {
        if (value === undefined) continue
        if (name === 'text') {
            const checked = checkQuickReplyText(value)
            if (!checked.ok) return refuse(400, 'bad_request', `text ${checked.message}.`)
            if (checked.value === undefined) return refuse(400, 'bad_request', 'text must not be empty.')
            fields.text = checked.value
        } else if (name === 'color') {
            const checked = checkQuickReplyColor(value)
            if (!checked.ok) return refuse(400, 'bad_request', `color ${checked.message}.`)
            fields.color = checked.value
        } else if (name === 'index') {
            if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > lastIndex) {
                return refuse(400, 'bad_request', `index must be a whole number from 0 (first) to ${lastIndex}.`)
            }
            fields.index = value
        } else return refuse(400, 'bad_request', `There is no field "${name}" (fields: text, color, index).`)
    }
    return { ok: true, fields }
}

/** Colouring one of the app's own replies does not save a list: a phone reads a saved list as «the person wrote these». */
function patchOf(chat: ChatPreferences | undefined, rows: ApiQuickReply[], id: string | null): QuickReplyChange {
    const texts = rows.map((row) => row.text)
    const stillDefault = chat?.quickReplies === undefined && JSON.stringify(texts) === JSON.stringify(DEFAULT_QUICK_REPLIES)
    const colors = rows.flatMap((row) => (row.color ? [[row.text, row.color] as const] : []))
    return { ok: true, id, patch: { quickReplies: stillDefault ? null : texts, quickReplyColors: colors.length > 0 ? Object.fromEntries(colors) : null } }
}

const alreadyThere = (text: string): QuickReplyRefusal => refuse(409, 'quick_reply_exists', `"${text}" is already one of the quick replies.`)

/** `ref`: the reply's id, or its text. */
function indexOf(rows: ApiQuickReply[], ref: string): number {
    const byId = rows.findIndex((row) => row.id === ref)
    return byId >= 0 ? byId : rows.findIndex((row) => row.text === ref.trim())
}

const notFound = (ref: string): QuickReplyRefusal =>
    refuse(404, 'quick_reply_not_found', `No quick reply "${ref}". It may have been changed or removed — GET /v1/quick-replies lists them.`)

export function addQuickReply(chat: ChatPreferences | undefined, body: unknown): QuickReplyChange {
    const rows = rowsOf(chat)
    const read = readFields(body, rows.length)
    if (!read.ok) return read
    const { text, color, index } = read.fields
    if (text === undefined) return refuse(400, 'bad_request', 'text is required.')
    if (rows.some((row) => row.text === text)) return alreadyThere(text)
    if (rows.length >= MAX_QUICK_REPLIES) return refuse(409, 'quick_replies_full', `There are ${MAX_QUICK_REPLIES} quick replies already, the most the chat shows. Remove one first.`)
    const row = { id: quickReplyId(text), text, color: color ?? null }
    rows.splice(index ?? rows.length, 0, row)
    return patchOf(chat, rows, row.id)
}

export function updateQuickReply(chat: ChatPreferences | undefined, ref: string, body: unknown): QuickReplyChange {
    const rows = rowsOf(chat)
    const at = indexOf(rows, ref)
    if (at < 0) return notFound(ref)
    const read = readFields(body, rows.length - 1)
    if (!read.ok) return read
    const { text = rows[at].text, color = rows[at].color, index = at } = read.fields
    if (Object.keys(read.fields).length === 0) return refuse(400, 'bad_request', 'Send at least one of text, color and index.')
    if (rows.some((row, i) => i !== at && row.text === text)) return alreadyThere(text)
    const row = { id: quickReplyId(text), text, color }
    rows.splice(at, 1)
    rows.splice(index, 0, row)
    return patchOf(chat, rows, row.id)
}

export function removeQuickReply(chat: ChatPreferences | undefined, ref: string): QuickReplyChange {
    const rows = rowsOf(chat)
    const at = indexOf(rows, ref)
    if (at < 0) return notFound(ref)
    rows.splice(at, 1)
    return patchOf(chat, rows, null)
}
