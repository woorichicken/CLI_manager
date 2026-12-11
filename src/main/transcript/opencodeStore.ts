// After ovis (https://github.com/devswha/ovis, 175d24c) — MIT, Copyright (c) 2026 devswha. Modified.
// Source: server/opencode.ts (withStore, storeFlavor, loadSession1, sessionView1, MAX_V1_ROWS,
// opencodeSessionsTitled, the 1.x tool-output and image lookups). bun:sqlite → Node's built-in node:sqlite.
//
// Reads OpenCode's store read-only, one session at a time. The file holds every conversation of every
// project on this Mac: nothing here lists or returns another session's rows, except the ids `sessionsIn`
// names for binding a terminal to its session.
import { existsSync } from 'fs'
import { createRequire } from 'module'
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite'
import { adaptOpencodeV2Message, OPENCODE_IMAGE_REF, OPENCODE_SESSION_ID, OPENCODE_TOOL_REF, opencodeDatabasePath, opencodeImages, opencodeTerminalTitle, opencodeTitleStart, opencodeToolText, type OpencodeMessage } from './opencodeTranscript'

type Row = Record<string, unknown>

/** A session larger than this is left to the terminal rather than read whole on the main thread (ovis MAX_V1_ROWS). */
export const MAX_SESSION_ROWS = 10_000
/** …or larger than this in bytes (ovis: four 16MB windows). The largest session on this Mac: 4.1MB, read in 100ms. */
export const MAX_SESSION_BYTES = 64 * 1024 * 1024
/** OpenCode writes while the chat reads (WAL): wait this long for a lock, then try on the next poll. */
const BUSY_TIMEOUT_MS = 250

export type SessionRead =
    | { kind: 'session'; messages: OpencodeMessage[]; end: number; signature: string }
    | { kind: 'unchanged'; signature: string }
    | { kind: 'missing' }
    | { kind: 'too_large' }

/**
 * node:sqlite, loaded when first needed: Node prints an ExperimentalWarning on load, and an app that never
 * reads an OpenCode store should not pay for it (Electron 39's Node 22 has it; measured 2026-11-27).
 */
let sqlite: { DatabaseSync: typeof DatabaseSyncType } | null = null
function database(path: string): DatabaseSyncType {
    sqlite ??= createRequire(__filename)('node:sqlite') as { DatabaseSync: typeof DatabaseSyncType }
    const db = new sqlite.DatabaseSync(path, { readOnly: true })
    try {
        db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
    } catch (error) {
        // not left open: the sync asks every few seconds (review)
        db.close()
        throw error
    }
    return db
}

interface StoreSchema {
    v1: boolean
    v2: boolean
    v2Parts: boolean
}

/** Read related rows from one snapshot while OpenCode can keep writing in WAL mode. */
function withStore<T>(path: string | null, use: (db: DatabaseSyncType, schema: StoreSchema) => T): T | null {
    if (path === null || !existsSync(path)) return null
    const db = database(path)
    try {
        db.exec('BEGIN')
        const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('session', 'message', 'part', 'session_v2', 'session_message', 'session_part')").all() as { name: string }[]).map((row) => row.name))
        const v1 = tables.has('session') && tables.has('message') && tables.has('part')
        const v2 = tables.has('session_v2') && tables.has('session_message')
        if ((!v1 && !v2) || (tables.has('session_v2') && !v2)) return null
        return use(db, { v1, v2, v2Parts: v2 && tables.has('session_part') })
    } finally {
        db.close()
    }
}

function sessionVersion(db: DatabaseSyncType, schema: StoreSchema, id: string): 1 | 2 | null {
    if (schema.v2 && db.prepare('SELECT 1 FROM session_v2 WHERE id = ?').get(id)) return 2
    if (schema.v1 && db.prepare('SELECT 1 FROM session WHERE id = ?').get(id)) return 1
    return null
}

/** After migration, v1 rows can still exist under the same id with an out-of-date title or directory. */
function sessionRows(schema: StoreSchema): string {
    const fields = 'id, title, directory, parent_id, time_updated'
    if (!schema.v2) return `SELECT ${fields} FROM session`
    const v2 = `SELECT ${fields} FROM session_v2`
    if (!schema.v1) return v2
    return `${v2} UNION ALL SELECT ${fields} FROM session WHERE id NOT IN (SELECT id FROM session_v2)`
}

function parse(data: unknown): Row {
    if (typeof data !== 'string') return {}
    try {
        const value = JSON.parse(data)
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {}
    } catch {
        return {}
    }
}

/**
 * How many of the session's messages a /undo left (`session.revert` names the first one it took back) and
 * a signature that changes whenever any of its rows does (a step rewritten in place moves `time_updated`).
 */
function view(db: DatabaseSyncType, sessionId: string): { end: number; rows: number; signature: string } | null {
    const session = db.prepare('SELECT revert FROM session WHERE id = ?').get(sessionId) as { revert: string | null } | undefined
    if (!session) return null
    const stats = db
        .prepare('SELECT (SELECT count(*) FROM message WHERE session_id = ?) AS messages, (SELECT max(time_updated) FROM message WHERE session_id = ?) AS updated, (SELECT count(*) FROM part WHERE session_id = ?) AS parts, (SELECT max(time_updated) FROM part WHERE session_id = ?) AS partUpdated')
        .get(sessionId, sessionId, sessionId, sessionId) as { messages: number; updated: number | null; parts: number; partUpdated: number | null }
    let end = stats.messages
    const boundary = parse(session.revert).messageID
    if (typeof boundary === 'string') {
        const row = db.prepare('SELECT time_created FROM message WHERE id = ? AND session_id = ?').get(boundary, sessionId) as { time_created: number } | undefined
        if (row) {
            end = (db.prepare('SELECT count(*) AS n FROM message WHERE session_id = ? AND (time_created < ? OR (time_created = ? AND id < ?))').get(sessionId, row.time_created, row.time_created, boundary) as { n: number }).n
        }
    }
    return { end, rows: stats.messages + stats.parts, signature: `1:${end}:${stats.messages}:${stats.updated}:${stats.parts}:${stats.partUpdated}` }
}

/** The session's messages with their parts, in OpenCode's own order: (time_created, id) — ids do not sort by time. */
function load(db: DatabaseSyncType, sessionId: string): OpencodeMessage[] {
    const rows = db.prepare('SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id').all(sessionId) as { id: string; data: string }[]
    const parts = new Map<string, Row[]>()
    for (const part of db.prepare('SELECT message_id, data FROM part WHERE session_id = ? ORDER BY time_created, id').all(sessionId) as { message_id: string; data: string }[]) {
        const list = parts.get(part.message_id) ?? []
        list.push(parse(part.data))
        parts.set(part.message_id, list)
    }
    return rows.map((row) => ({ id: row.id, data: parse(row.data), parts: parts.get(row.id) ?? [] }))
}

interface V2MessageRow {
    id: string
    type: string
    seq: number
    data: string
    time_created: number
}

function v2Boundary(db: DatabaseSyncType, id: string): number | null {
    const session = db.prepare('SELECT revert FROM session_v2 WHERE id = ?').get(id)
    const messageId = parse(session?.revert).messageID
    if (typeof messageId !== 'string') return null
    const row = db.prepare('SELECT seq FROM session_message WHERE session_id = ? AND id = ?').get(id, messageId)
    return typeof row?.seq === 'number' ? row.seq : null
}

function readV2(db: DatabaseSyncType, schema: StoreSchema, id: string, known?: string): SessionRead {
    const boundary = v2Boundary(db, id)
    const stats = db.prepare('SELECT count(*) AS n, max(time_updated) AS updated, max(seq) AS seq FROM session_message WHERE session_id = ?').get(id) as { n: number; updated: number | null; seq: number | null }
    const parts = schema.v2Parts
        ? db.prepare('SELECT count(*) AS n, max(time_updated) AS updated FROM session_part WHERE session_id = ?').get(id) as { n: number; updated: number | null }
        : { n: 0, updated: null }
    const signature = `2:${boundary}:${stats.n}:${stats.updated}:${stats.seq}:${parts.n}:${parts.updated}`
    if (signature === known) return { kind: 'unchanged', signature }
    if (stats.n + parts.n > MAX_SESSION_ROWS) return { kind: 'too_large' }
    const bytes = db.prepare('SELECT coalesce(sum(length(CAST(data AS BLOB))), 0) AS n FROM session_message WHERE session_id = ?').get(id) as { n: number }
    const partBytes = parts.n > 0
        ? (db.prepare('SELECT coalesce(sum(length(CAST(data AS BLOB))), 0) AS n FROM session_part WHERE session_id = ?').get(id) as { n: number }).n
        : 0
    if (bytes.n + partBytes > MAX_SESSION_BYTES) return { kind: 'too_large' }

    const rows = db.prepare('SELECT id, type, seq, data, time_created FROM session_message WHERE session_id = ? ORDER BY seq').all(id) as unknown as V2MessageRow[]
    const splitParts = new Map<string, Row[]>()
    if (parts.n > 0) {
        for (const part of db.prepare('SELECT message_id, data FROM session_part WHERE session_id = ? ORDER BY message_id, ordinal').all(id) as { message_id: string; data: string }[]) {
            const list = splitParts.get(part.message_id) ?? []
            list.push(parse(part.data))
            splitParts.set(part.message_id, list)
        }
    }
    const messages = rows.filter((row) => boundary === null || row.seq < boundary)
        .map((row) => adaptOpencodeV2Message(row.id, row.type, parse(row.data), row.time_created, splitParts.get(row.id)))
    return { kind: 'session', messages, end: messages.length, signature }
}

/** The session read whole, or a cached signature when its rows have not changed. */
export function readSession(path: string | null, sessionId: string, known?: string): SessionRead {
    if (!OPENCODE_SESSION_ID.test(sessionId)) return { kind: 'missing' }
    const read = withStore(path, (db, schema): SessionRead => {
        const version = sessionVersion(db, schema, sessionId)
        if (version === 2) return readV2(db, schema, sessionId, known)
        if (version === null) return { kind: 'missing' }
        const shape = view(db, sessionId)
        if (shape === null) return { kind: 'missing' }
        if (shape.signature === known) return { kind: 'unchanged', signature: shape.signature }
        if (shape.rows > MAX_SESSION_ROWS) return { kind: 'too_large' }
        const bytes = db
            .prepare('SELECT (SELECT coalesce(sum(length(data)), 0) FROM message WHERE session_id = ?) + (SELECT coalesce(sum(length(data)), 0) FROM part WHERE session_id = ?) AS n')
            .get(sessionId, sessionId) as { n: number }
        if (bytes.n > MAX_SESSION_BYTES) return { kind: 'too_large' }
        return { kind: 'session', messages: load(db, sessionId), end: shape.end, signature: shape.signature }
    })
    return read ?? { kind: 'missing' }
}

function liveV2Message(db: DatabaseSyncType, schema: StoreSchema, sessionId: string, messageId: string): OpencodeMessage | null {
    const row = db.prepare('SELECT id, type, seq, data, time_created FROM session_message WHERE session_id = ? AND id = ?').get(sessionId, messageId) as V2MessageRow | undefined
    if (!row) return null
    const boundary = v2Boundary(db, sessionId)
    if (boundary !== null && row.seq >= boundary) return null
    const parts = schema.v2Parts
        ? db.prepare('SELECT data FROM session_part WHERE session_id = ? AND message_id = ? ORDER BY ordinal').all(sessionId, messageId).map((part) => parse(part.data))
        : []
    return adaptOpencodeV2Message(row.id, row.type, parse(row.data), row.time_created, parts.length > 0 ? parts : undefined)
}

/** A message of the session not taken back by a /undo, with its parts; null otherwise. */
function liveMessage(db: DatabaseSyncType, schema: StoreSchema, sessionId: string, messageId: string): OpencodeMessage | null {
    const version = sessionVersion(db, schema, sessionId)
    if (version === 2) return liveV2Message(db, schema, sessionId, messageId)
    if (version === null) return null
    const shape = view(db, sessionId)
    if (shape === null) return null
    const row = db.prepare('SELECT id, data, time_created FROM message WHERE id = ? AND session_id = ?').get(messageId, sessionId) as { id: string; data: string; time_created: number } | undefined
    if (!row) return null
    const before = (db.prepare('SELECT count(*) AS n FROM message WHERE session_id = ? AND (time_created < ? OR (time_created = ? AND id < ?))').get(sessionId, row.time_created, row.time_created, row.id) as { n: number }).n
    if (before >= shape.end) return null
    const parts = (db.prepare('SELECT data FROM part WHERE message_id = ? AND session_id = ? ORDER BY time_created, id').all(messageId, sessionId) as { data: string }[]).map((part) => parse(part.data))
    return { id: row.id, data: parse(row.data), parts }
}

/** The whole output of a tool block the chat cut (`<message id>:<block>`), from this session only. */
export function toolOutput(path: string | null, sessionId: string, ref: string): string | null {
    const match = OPENCODE_TOOL_REF.exec(ref)
    if (!match || !OPENCODE_SESSION_ID.test(sessionId)) return null
    return withStore(path, (db, schema) => {
        const message = liveMessage(db, schema, sessionId, match[1])
        const block = message?.parts[Number(match[2])]
        return block && block.type === 'tool' ? opencodeToolText(block) : null
    })
}

/** A picture of the session by its ref (`opencode:<message id>:<n>`), from this session only. */
export function image(path: string | null, sessionId: string, ref: string): { mediaType: string; data: string } | null {
    const match = OPENCODE_IMAGE_REF.exec(ref)
    if (!match || !OPENCODE_SESSION_ID.test(sessionId)) return null
    return withStore(path, (db, schema) => {
        const message = liveMessage(db, schema, sessionId, match[1])
        const found = message ? opencodeImages(message)[Number(match[2])] : undefined
        return found ? { mediaType: found.media_type, data: found.data } : null
    })
}

/** Whether the store holds this session. */
export function hasSession(path: string | null, sessionId: string): boolean {
    if (!OPENCODE_SESSION_ID.test(sessionId)) return false
    return withStore(path, (db, schema) => sessionVersion(db, schema, sessionId) !== null) ?? false
}

/**
 * Whether the store is readable and holds `sessionId`, or `null` when the store itself cannot
 * be read (missing file, unsupported schema, or SQLite error — callers must preserve the binding).
 */
export function sessionExistsInStore(path: string | null, sessionId: string): boolean | null {
    try {
        return withStore(path, (db, schema) => OPENCODE_SESSION_ID.test(sessionId) && sessionVersion(db, schema, sessionId) !== null)
    } catch {
        return null
    }
}

/**
 * Clears a stored OpenCode binding on startup only when the app's default store is readable and
 * lacks `sessionId`, and neither `OPENCODE_DB` nor `XDG_DATA_HOME` redirects OpenCode elsewhere.
 */
export function shouldClearOpencodeSession(sessionId: string, env: Record<string, string | undefined>, home: string): boolean {
    if (env.OPENCODE_DB || env.XDG_DATA_HOME) return false
    return sessionExistsInStore(opencodeDatabasePath(env, home), sessionId) === false
}

/** Every session whose terminal title OpenCode would make `terminalTitle` (a cut title stands for several). */
export function sessionsTitled(path: string | null, terminalTitle: string): string[] {
    const start = opencodeTitleStart(terminalTitle)
    if (start === null) return []
    return (
        withStore(path, (db, schema) =>
            (db.prepare(`SELECT id, title FROM (${sessionRows(schema)}) WHERE substr(title, 1, length(?)) = ?`).all(start, start) as { id: string; title: unknown }[]).flatMap((row) =>
                typeof row.title === 'string' && opencodeTerminalTitle(row.title) === terminalTitle ? [row.id] : []
            )
        ) ?? []
    )
}

/** A top-level session a terminal's OpenCode may show: in its folder, used since `since`. */
export interface SessionCandidate {
    id: string
    title: string
    updated: number
}

/**
 * Top-level sessions in one of `folders` among `ids`, newest first, with when each was last used (ms).
 * Subagent sessions (`parent_id`) are never a terminal's.
 */
export function sessionsIn(path: string | null, folders: readonly string[], ids: readonly string[]): SessionCandidate[] {
    if (folders.length === 0 || ids.length === 0) return []
    const inFolders = folders.map(() => '?').join(', ')
    const inIds = ids.map(() => '?').join(', ')
    return (
        withStore(path, (db, schema) =>
            (db.prepare(`SELECT id, title, time_updated FROM (${sessionRows(schema)}) WHERE parent_id IS NULL AND directory IN (${inFolders}) AND id IN (${inIds}) ORDER BY time_updated DESC`).all(...folders, ...ids) as { id: string; title: unknown; time_updated: number }[]).map((row) => ({
                id: row.id,
                title: typeof row.title === 'string' ? row.title : '',
                updated: row.time_updated
            }))
        ) ?? []
    )
}
