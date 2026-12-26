import { randomUUID } from 'crypto'
import { chmodSync, closeSync, copyFileSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { isSameMessage, type StarredMessage } from '../shared/stars'
import { chatAgentOf } from '../shared/conversation'

export interface StoredStar extends StarredMessage {
    /** the message itself, its secrets masked */
    text: string
    /** the start command to resume with; absent when it held a secret */
    command?: string
    /** TerminalSession.claudeConfigDir */
    claudeConfigDir?: string
}

export const STAR_MAX = 1000
const FILE_VERSION = 1
const OWNER_ONLY = 0o600
/** Stars taken off this run, so the row still on screen can put one back. */
const REMOVED_MAX = 50

/**
 * The starred messages in one file of their own, this user's to read only. A file that cannot be understood is copied
 * beside itself before anything is written over it; one that cannot be read at all is never written over.
 */
export class StarStore {
    private stars: StoredStar[] = []
    private readonly removed = new Map<string, StoredStar>()
    private unreadable: string | null = null

    constructor(private readonly file: string, private readonly now: () => number = Date.now) {
        this.load()
    }

    list(): readonly StoredStar[] {
        return this.stars
    }

    get(id: string): StoredStar | undefined {
        return this.stars.find((star) => star.id === id)
    }

    add(star: StoredStar): void {
        this.refuseWhenFull()
        // a clock set back must not file a new star under older ones
        const starredAt = Math.max(star.starredAt, (this.stars[0]?.starredAt ?? 0) + 1)
        this.save([{ ...star, starredAt }, ...this.stars])
    }

    remove(id: string): void {
        const star = this.get(id)
        if (!star) return
        this.save(this.stars.filter((kept) => kept !== star))
        this.removed.set(id, star)
        if (this.removed.size > REMOVED_MAX) this.removed.delete(this.removed.keys().next().value!)
    }

    canRestore(id: string): boolean {
        return this.removed.has(id)
    }

    replace(star: StoredStar): void {
        this.save(this.stars.map((kept) => (kept.id === star.id ? star : kept)))
    }

    /** The person's line on a star; empty takes it off. False: no such star. */
    setNote(id: string, note: string): boolean {
        const star = this.get(id)
        if (!star) return false
        const { note: _old, ...rest } = star
        this.save(this.stars.map((kept) => (kept === star ? { ...rest, ...(note ? { note } : {}) } : kept)))
        return true
    }

    /** Back where it was: the list is newest star first. Nothing to add when its message was starred again meanwhile. */
    restore(id: string): boolean {
        const star = this.removed.get(id)
        if (!star) return this.get(id) !== undefined
        if (this.stars.some((kept) => isSameMessage(kept, star))) {
            this.removed.delete(id)
            return true
        }
        this.refuseWhenFull()
        this.save([...this.stars, star].sort((a, b) => b.starredAt - a.starredAt))
        this.removed.delete(id)
        return true
    }

    private refuseWhenFull(): void {
        if (this.stars.length >= STAR_MAX) throw new Error(`The app keeps ${STAR_MAX} stars. Remove some first.`)
    }

    private load(): void {
        let raw: string
        try {
            raw = readFileSync(this.file, 'utf8')
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
            this.unreadable = error instanceof Error ? error.message : String(error)
            console.error('[stars] could not read the starred messages', error)
            return
        }
        const { stars, whole } = readStars(raw)
        this.stars = stars
        if (!whole) this.setAside()
        try {
            chmodSync(this.file, OWNER_ONLY)
        } catch (error) {
            console.warn('[stars] could not restrict the file', error)
        }
    }

    private setAside(): void {
        const copy = join(dirname(this.file), `${basename(this.file, '.json')}.damaged-${this.now()}.json`)
        try {
            copyFileSync(this.file, copy)
            chmodSync(copy, OWNER_ONLY)
            console.warn('[stars] part of the starred messages could not be read; the file is kept as', copy)
        } catch (error) {
            this.unreadable = error instanceof Error ? error.message : String(error)
            console.error('[stars] a damaged file could not be copied aside', error)
        }
    }

    private save(next: StoredStar[]): void {
        if (this.unreadable) throw new Error(`The starred messages file could not be read (${this.unreadable}), so it was left as it is.`)
        const temp = `${this.file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
        try {
            mkdirSync(dirname(this.file), { recursive: true })
            const handle = openSync(temp, 'wx', OWNER_ONLY)
            try {
                writeFileSync(handle, JSON.stringify({ version: FILE_VERSION, stars: next }))
                fsyncSync(handle)
            } finally {
                closeSync(handle)
            }
            renameSync(temp, this.file)
        } catch (error) {
            rmSync(temp, { force: true })
            throw error
        }
        this.stars = next
    }
}

function readStars(raw: string): { stars: StoredStar[]; whole: boolean } {
    let saved: { version?: unknown; stars?: unknown } | null
    try {
        saved = JSON.parse(raw)
    } catch {
        return { stars: [], whole: false }
    }
    if (saved?.version !== FILE_VERSION || !Array.isArray(saved.stars)) return { stars: [], whole: false }
    const seen = new Set<string>()
    const stars = saved.stars.filter((star): star is StoredStar => {
        if (!isStar(star) || seen.has(star.id)) return false
        seen.add(star.id)
        return true
    })
    return { stars, whole: stars.length === saved.stars.length }
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isTextOrAbsent = (value: unknown): boolean => value === undefined || isText(value)
const isTextOrNull = (value: unknown): boolean => value === null || isText(value)

function isStar(value: unknown): value is StoredStar {
    if (typeof value !== 'object' || value === null) return false
    const star = value as Partial<StoredStar>
    return [star.id, star.conversationId, star.preview, star.text, star.sessionId, star.sessionName, star.workspaceName].every(isText)
        && [star.remoteHost, star.from, star.cwd, star.command, star.claudeConfigDir, star.note].every(isTextOrAbsent)
        && [star.turnTs, star.saidAt].every(isTextOrNull)
        && [star.starredAt, star.turnIndex, star.words?.hash, star.words?.length].every(Number.isFinite)
        && (star.mayGrow === undefined || star.mayGrow === true)
        && (star.role === 'user' || star.role === 'assistant')
        && chatAgentOf(star.agent) !== null
}
