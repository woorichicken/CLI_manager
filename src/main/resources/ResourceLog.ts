import { createRequire } from 'module'
import type { DatabaseSync } from 'node:sqlite'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, renameSync, statSync } from 'fs'
import { join } from 'path'
import { condenseSystem, condenseUsers, packUsers, unpackUsers, type SystemRow, type UserRow } from './condense'
import type { RecordingMark, StoredEvent } from './history'

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
export const KEEP_DAYS = 7
/** Minute by minute for a day, then one row per five minutes. */
export const FINE_MS = DAY_MS
export const COARSE_MS = 5 * MINUTE_MS
export const MAX_BYTES = 60 * 1024 * 1024
/** Less free disk than this: nothing more is written, so the log is never what fills it. */
export const MIN_FREE_DISK_BYTES = 2 * 1000 ** 3
const EVENTS_MAX = 5_000
/** SQLITE_CORRUPT, SQLITE_NOTADB */
const DAMAGED = new Set([11, 26])
/** Rows are one stretch when the next begins where the last ended, give or take this. */
const SEAM_MS = 5_000
/** Names no row uses any more are looked for only once there are this many: it reads every row. */
const NAMES_MAX = 3_000

export interface Who { kind: string; key: string; name: string; workspace: string }
export interface UsersAt { at: number; ms: number; users: Array<UserRow & Who & { words: string }> }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS system (at INTEGER PRIMARY KEY, ms INTEGER, cpu REAL, cpuPeak REAL, demand INTEGER, compressed INTEGER, swap INTEGER, swapPeak INTEGER, pressure INTEGER, diskFree INTEGER, memTotal INTEGER, diskTotal INTEGER);
CREATE TABLE IF NOT EXISTS users (at INTEGER PRIMARY KEY, ms INTEGER, rows TEXT);
CREATE TABLE IF NOT EXISTS who (id INTEGER PRIMARY KEY, kind TEXT, key TEXT, name TEXT, workspace TEXT, UNIQUE (kind, key, name, workspace));
CREATE TABLE IF NOT EXISTS words (id INTEGER PRIMARY KEY, text TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, at INTEGER, body TEXT);
CREATE INDEX IF NOT EXISTS events_at ON events (at);`

/**
 * This Mac's resource history on disk: `<dir>/history.sqlite`, 0600 in a 0700 folder. Numbers and names only — a
 * program's name, never its arguments, where keys travel.
 */
export class ResourceLog {
    private db: DatabaseSync | null = null
    private readonly file: string

    constructor(private readonly dir: string, private readonly maxBytes = MAX_BYTES) {
        this.file = join(dir, 'history.sqlite')
    }

    get exists(): boolean {
        return existsSync(this.file)
    }

    open(): void {
        if (this.db) return
        mkdirSync(this.dir, { recursive: true, mode: 0o700 })
        chmodSync(this.dir, 0o700)
        try {
            this.db = this.connect()
        } catch (error) {
            // only a file that is no database, or a broken one, is put aside — one that is locked is whole
            if (!DAMAGED.has((error as { errcode?: number }).errcode ?? 0)) throw error
            console.warn('[resources] the history could not be read; a new one is started:', error)
            const aside = join(this.dir, `history.damaged-${Date.now()}.sqlite`)
            // its -wal must not be read into the new file
            for (const suffix of ['', '-wal', '-shm']) if (existsSync(this.file + suffix)) renameSync(this.file + suffix, aside + suffix)
            this.db = this.connect()
        }
    }

    close(): void {
        this.db?.close()
        this.db = null
    }

    private connect(): DatabaseSync {
        // made here so that it — and the -wal and -shm SQLite makes beside it — is never readable by others
        closeSync(openSync(this.file, 'a', 0o600))
        chmodSync(this.file, 0o600)
        const { DatabaseSync: Database } = createRequire(__filename)('node:sqlite') as { DatabaseSync: typeof DatabaseSync }
        const db = new Database(this.file)
        try {
            db.exec('PRAGMA busy_timeout = 500; PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
            db.exec(SCHEMA)
        } catch (error) {
            db.close()
            throw error
        }
        return db
    }

    private get database(): DatabaseSync {
        if (!this.db) throw new Error('The resource history is not open')
        return this.db
    }

    private all<T>(sql: string, ...values: Array<string | number>): T[] {
        return this.database.prepare(sql).all(...values) as T[]
    }

    private inOneGo(work: () => void): void {
        this.database.exec('BEGIN')
        try {
            work()
            this.database.exec('COMMIT')
        } catch (error) {
            this.database.exec('ROLLBACK')
            throw error
        }
    }

    addMinute(system: SystemRow, users: Array<Omit<UserRow, 'who' | 'programs'> & Who & { words: string }>): void {
        this.inOneGo(() => {
            this.putSystem(system)
            const rows = users.map(({ kind, key, name, workspace, words, ...numbers }) => ({ ...numbers, who: this.whoId({ kind, key, name, workspace }), programs: this.wordsId(words) }))
            this.putUsers(system.at, system.ms, rows)
        })
    }

    addEvent(id: string, event: StoredEvent): void {
        this.database.prepare('INSERT OR IGNORE INTO events VALUES (?, ?, ?)').run(id, event.at, JSON.stringify(event))
    }

    hasEvent(id: string): boolean {
        return this.all('SELECT 1 FROM events WHERE id = ?', id).length > 0
    }

    system(from: number, to: number): SystemRow[] {
        return this.all<SystemRow>('SELECT * FROM system WHERE at > ? AND at - ms < ? ORDER BY at', from, to)
    }

    events(from: number, to: number): StoredEvent[] {
        return this.all<{ body: string }>('SELECT body FROM events WHERE at >= ? AND at <= ? ORDER BY at', from, to).map(({ body }) => JSON.parse(body) as StoredEvent)
    }

    /** Every beginning and stop of the recording that is kept, oldest first. */
    marks(): RecordingMark[] {
        return this.all<{ body: string }>("SELECT body FROM events WHERE id GLOB 'started-*' OR id GLOB 'stopped-*' OR id GLOB 'resumed-*' ORDER BY at, rowid").map(({ body }) => JSON.parse(body) as RecordingMark)
    }

    /** The users in the stretch `at` falls in, or in the last one before it that ended within `within` ms. */
    usersAt(at: number, within: number): UsersAt | null {
        const [row] = this.all<{ at: number; ms: number; rows: string }>('SELECT * FROM users WHERE at >= ? ORDER BY at LIMIT 1', at).filter((next) => next.at - next.ms <= at)
            .concat(this.all<{ at: number; ms: number; rows: string }>('SELECT * FROM users WHERE at < ? AND at >= ? ORDER BY at DESC LIMIT 1', at, at - within))
        return row ? this.named(row) : null
    }

    /** The first users kept at or after `from`, not after `to`. */
    firstUsersFrom(from: number, to: number): UsersAt | null {
        const [row] = this.all<{ at: number; ms: number; rows: string }>('SELECT * FROM users WHERE at >= ? AND at <= ? ORDER BY at LIMIT 1', from, to)
        return row ? this.named(row) : null
    }

    since(): number | null {
        const [row] = this.all<{ since: number | null }>('SELECT MIN(at - ms) AS since FROM system')
        return row?.since ?? null
    }

    lastAt(): number | null {
        const [row] = this.all<{ last: number | null }>('SELECT MAX(at) AS last FROM system')
        return row?.last ?? null
    }

    /** What the rows take, without the room SQLite has freed and not given back yet. */
    usedBytes(): number {
        const pragma = (name: string): number => Object.values(this.all<Record<string, number>>(`PRAGMA ${name}`)[0])[0]
        return (pragma('page_count') - pragma('freelist_count')) * pragma('page_size')
    }

    fileBytes(): number {
        return [this.file, `${this.file}-wal`].reduce((sum, file) => sum + (existsSync(file) ? statSync(file).size : 0), 0)
    }

    /** Older than a day → five-minute rows; older than a week → gone; still too large → the oldest go first. */
    tidy(now: number): void {
        this.inOneGo(() => {
            const oldest = now - KEEP_DAYS * DAY_MS
            for (const table of ['system', 'users', 'events']) this.database.prepare(`DELETE FROM ${table} WHERE at < ?`).run(oldest)
            this.database.prepare('DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY at DESC LIMIT ?)').run(EVENTS_MAX)
            this.condenseBefore(Math.floor((now - FINE_MS) / COARSE_MS) * COARSE_MS)
        })
        this.shrinkTo(this.maxBytes)
        this.forgetUnusedNames()
        this.database.exec('PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE);')
    }

    private condenseBefore(limit: number): void {
        const slot = (row: { at: number }): number => Math.ceil(row.at / COARSE_MS)
        // rows with a hole between them stay apart: one row over both would claim the hole
        const groups = <T extends { at: number; ms: number }>(rows: T[]): T[][] => {
            const runs: T[][] = []
            for (const row of rows) {
                const run = runs.at(-1)
                const last = run?.at(-1)
                if (run && last && slot(last) === slot(row) && row.at - row.ms - last.at <= SEAM_MS) run.push(row)
                else runs.push([row])
            }
            return runs.filter((run) => run.length > 1)
        }
        const remove = (table: string, rows: Array<{ at: number }>): void => {
            const statement = this.database.prepare(`DELETE FROM ${table} WHERE at = ?`)
            for (const row of rows) statement.run(row.at)
        }
        for (const group of groups(this.all<SystemRow>('SELECT * FROM system WHERE at <= ? AND ms < ? ORDER BY at', limit, COARSE_MS - MINUTE_MS))) {
            remove('system', group)
            this.putSystem(condenseSystem(group))
        }
        const who = this.database.prepare('SELECT kind, key FROM who WHERE id = ?')
        const known = new Map<number, string>()
        const userOf = (id: number): string => {
            const row = known.has(id) ? undefined : who.get(id) as Pick<Who, 'kind' | 'key'> | undefined
            if (row) known.set(id, `${row.kind}:${row.key}`)
            return known.get(id) ?? String(id)
        }
        for (const group of groups(this.all<{ at: number; ms: number; rows: string }>('SELECT * FROM users WHERE at <= ? AND ms < ? ORDER BY at', limit, COARSE_MS - MINUTE_MS))) {
            remove('users', group)
            const ms = group.reduce((sum, row) => sum + row.ms, 0)
            this.putUsers(group[group.length - 1].at, ms, condenseUsers(group.map((row) => ({ ms: row.ms, users: unpackUsers(row.rows) })), userOf))
        }
    }

    private shrinkTo(limit: number): void {
        for (let rounds = 0; rounds < 50 && this.usedBytes() > limit; rounds++) {
            const [range] = this.all<{ first: number | null; last: number | null }>('SELECT MIN(at) AS first, MAX(at) AS last FROM system')
            if (range?.first == null || range.last == null || range.first === range.last) return
            const cut = range.first + Math.ceil((range.last - range.first) / 10)
            for (const table of ['system', 'users', 'events']) this.database.prepare(`DELETE FROM ${table} WHERE at <= ?`).run(cut)
        }
    }

    private forgetUnusedNames(): void {
        const [{ names }] = this.all<{ names: number }>('SELECT (SELECT COUNT(*) FROM who) + (SELECT COUNT(*) FROM words) AS names')
        if (names <= NAMES_MAX) return
        const who = new Set<number>()
        const words = new Set<number>()
        for (const { rows } of this.all<{ rows: string }>('SELECT rows FROM users')) for (const row of unpackUsers(rows)) { who.add(row.who); words.add(row.programs) }
        this.inOneGo(() => {
            for (const [table, used] of [['who', who], ['words', words]] as const) {
                const remove = this.database.prepare(`DELETE FROM ${table} WHERE id = ?`)
                for (const { id } of this.all<{ id: number }>(`SELECT id FROM ${table}`)) if (!used.has(id)) remove.run(id)
            }
        })
    }

    private putSystem(row: SystemRow): void {
        this.database.prepare('INSERT OR REPLACE INTO system VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(row.at, row.ms, row.cpu, row.cpuPeak, row.demand, row.compressed, row.swap, row.swapPeak, row.pressure, row.diskFree, row.memTotal, row.diskTotal)
    }

    private putUsers(at: number, ms: number, rows: UserRow[]): void {
        this.database.prepare('INSERT OR REPLACE INTO users VALUES (?, ?, ?)').run(at, ms, packUsers(rows))
    }

    private whoId({ kind, key, name, workspace }: Who): number {
        const find = this.database.prepare('SELECT id FROM who WHERE kind = ? AND key = ? AND name = ? AND workspace = ?')
        const found = find.get(kind, key, name, workspace) as { id: number } | undefined
        return found?.id ?? Number(this.database.prepare('INSERT INTO who (kind, key, name, workspace) VALUES (?, ?, ?, ?)').run(kind, key, name, workspace).lastInsertRowid)
    }

    private wordsId(text: string): number {
        if (!text) return 0
        const found = this.database.prepare('SELECT id FROM words WHERE text = ?').get(text) as { id: number } | undefined
        return found?.id ?? Number(this.database.prepare('INSERT INTO words (text) VALUES (?)').run(text).lastInsertRowid)
    }

    private named(row: { at: number; ms: number; rows: string }): UsersAt {
        const who = this.database.prepare('SELECT kind, key, name, workspace FROM who WHERE id = ?')
        const words = this.database.prepare('SELECT text FROM words WHERE id = ?')
        return {
            at: row.at, ms: row.ms,
            users: unpackUsers(row.rows).flatMap((user) => {
                const name = who.get(user.who) as unknown as Who | undefined
                return name ? [{ ...user, ...name, words: (words.get(user.programs) as { text: string } | undefined)?.text ?? '' }] : []
            })
        }
    }
}
