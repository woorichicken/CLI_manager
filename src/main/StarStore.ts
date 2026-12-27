import { createHash, randomUUID } from 'crypto'
import { chmodSync, closeSync, copyFileSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { isDeepStrictEqual } from 'util'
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
 * beside itself before anything is written over it; one that cannot be read at all is never written over. Two apps can have the
 * same file open: every change is made on what the file holds then (`catchUp`).
 */
export class StarStore {
    private stars: StoredStar[] = []
    private readonly removed = new Map<string, StoredStar>()
    private unreadable: string | null = null
    /** The file as this app last read or wrote it; null: there was none. */
    private print: string | null = null
    /** The disk has not taken what `setListed` last noted. */
    private behind = false
    /** Told when `catchUp` took over what another app wrote. */
    onTakenOver: (() => void) | null = null

    constructor(private readonly file: string, private readonly now: () => number = Date.now) {
        this.load()
    }

    list(): readonly StoredStar[] {
        return this.stars
    }

    get(id: string): StoredStar | undefined {
        return this.stars.find((star) => star.id === id)
    }

    /**
     * Before a change: what another app wrote into the file since is taken over, but for a note of a close (`listedWhenClosed`)
     * that this app does not have itself, on a star that is the same in all but the person's line. Throws when the file cannot be
     * read or understood; nothing is to be written then.
     */
    catchUp(): void {
        if (this.unreadable) return
        let raw: string
        try {
            raw = readFileSync(this.file, 'utf8')
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
            throw new Error(leftAsItIs(error instanceof Error ? error.message : String(error)))
        }
        const print = printOf(raw)
        if (print === this.print) return
        const { stars, whole } = readStars(raw)
        if (!whole) throw new Error(leftAsItIs('it was changed and is damaged'))
        this.print = print
        const noted = new Map(this.stars.filter((star) => star.listedWhenClosed).map((star) => [star.id, star]))
        this.stars = stars.map((star) => {
            const own = noted.get(star.id)
            if (own && isDeepStrictEqual({ ...own, note: star.note }, { ...star, note: star.note })) return star
            const { listedWhenClosed: _theirs, ...rest } = star
            return rest
        })
        this.onTakenOver?.()
    }

    add(star: StoredStar): void {
        this.catchUp()
        this.refuseWhenFull()
        // a clock set back must not file a new star under older ones
        const starredAt = Math.max(star.starredAt, (this.stars[0]?.starredAt ?? 0) + 1)
        this.save([{ ...star, starredAt }, ...this.stars])
    }

    remove(id: string): void {
        this.catchUp()
        const star = this.get(id)
        if (!star) return
        this.save(this.stars.filter((kept) => kept !== star))
        this.removed.set(id, star)
        if (this.removed.size > REMOVED_MAX) this.removed.delete(this.removed.keys().next().value!)
    }

    canRestore(id: string): boolean {
        return this.removed.has(id)
    }

    /** The same star on another message. What was noted as its session closed was noted of the message before. */
    replace(star: StoredStar): void {
        this.catchUp()
        const { listedWhenClosed: _before, ...moved } = star
        this.save(this.stars.map((kept) => (kept.id === star.id ? moved : kept)))
    }

    /** The person's line on a star; empty takes it off. False: no such star. */
    setNote(id: string, note: string): boolean {
        this.catchUp()
        const star = this.get(id)
        if (!star) return false
        const { note: _old, ...rest } = star
        this.save(this.stars.map((kept) => (kept === star ? { ...rest, ...(note ? { note } : {}) } : kept)))
        return true
    }

    /**
     * Whether each star's conversation was listed as its session closed; undefined leaves a star as it is. It holds from here on,
     * also when the disk refuses it; the next save of any kind writes it then.
     */
    setListed(listed: (star: StoredStar) => boolean | undefined): void {
        let unread: unknown
        try {
            this.catchUp()
        } catch (error) {
            unread = error
        }
        const next = this.stars.map((star) => {
            const now = listed(star)
            const { listedWhenClosed: before = false, ...rest } = star
            if (now === undefined || now === before) return star
            this.behind = true
            return { ...rest, ...(now ? { listedWhenClosed: true as const } : {}) }
        })
        this.stars = next
        if (unread) throw unread
        if (this.behind) this.save(next)
    }

    /** Back where it was: the list is newest star first. Not what was noted of its session, which may have closed meanwhile. Nothing to add when its message was starred again. */
    restore(id: string): boolean {
        this.catchUp()
        const star = this.removed.get(id)
        if (!star) return this.get(id) !== undefined
        if (this.stars.some((kept) => kept.id === id || isSameMessage(kept, star))) {
            this.removed.delete(id)
            return true
        }
        this.refuseWhenFull()
        const { listedWhenClosed: _before, ...back } = star
        this.save([...this.stars, back].sort((a, b) => b.starredAt - a.starredAt))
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
        this.print = printOf(raw)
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
        if (this.unreadable) throw new Error(leftAsItIs(this.unreadable))
        const saved = JSON.stringify({ version: FILE_VERSION, stars: next })
        const temp = `${this.file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
        try {
            mkdirSync(dirname(this.file), { recursive: true })
            const handle = openSync(temp, 'wx', OWNER_ONLY)
            try {
                writeFileSync(handle, saved)
                fsyncSync(handle)
            } finally {
                closeSync(handle)
            }
            renameSync(temp, this.file)
        } catch (error) {
            rmSync(temp, { force: true })
            throw error
        }
        this.print = printOf(saved)
        this.stars = next
        this.behind = false
    }
}

const printOf = (raw: string): string => createHash('sha256').update(raw).digest('hex')
const leftAsItIs = (why: string): string => `The starred messages file could not be read (${why}), so it was left as it is.`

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
        && [star.remoteHost, star.from, star.cwd, star.command, star.claudeConfigDir, star.note, star.workspaceId].every(isTextOrAbsent)
        && [star.turnTs, star.saidAt].every(isTextOrNull)
        && [star.starredAt, star.turnIndex, star.words?.hash, star.words?.length].every(Number.isFinite)
        && [star.mayGrow, star.listedWhenClosed].every((flag) => flag === undefined || flag === true)
        && (star.role === 'user' || star.role === 'assistant')
        && chatAgentOf(star.agent) !== null
}
