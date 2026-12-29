import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import type { SessionScreenStatus } from '../shared/types'
import { applyYourTurn, checkYourTurn, marksFrom, mergeYourTurn, parseYourTurn, turnsChanged, TURNS_NOT_SAVED, type EndedTurn, type TurnsChecked, type YourTurnMarks } from '../shared/yourTurn'

const OWNER_ONLY = 0o600

interface Kept {
    marks: YourTurnMarks
    /** the marks a window kept before the file did are in it: no such copy is taken again, whatever became of those marks */
    tookOver: boolean
}

const code = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? ''

/** The «Your turn» marks of every window and of the phone, in one file of their own. */
export class YourTurnStore {
    private kept: Kept = { marks: {}, tookOver: false }
    /** the disk has not taken the last change */
    private unsaved = false
    /** a file that could be neither read nor moved is not written over */
    private isBlocked = false

    constructor(private readonly file: string, private readonly onChange: (marks: YourTurnMarks) => void = () => undefined) {
        this.load()
    }

    list(): YourTurnMarks {
        return this.kept.marks
    }

    note(changes: readonly SessionScreenStatus[]): void {
        const marks = applyYourTurn(this.kept.marks, changes)
        if (marks === this.kept.marks && !this.unsaved) return
        const next = { ...this.kept, marks }
        this.unsaved = !this.save(next)
        this.adopt(next)
    }

    /** Done, for the turns on someone's screen: nothing is checked off that the disk did not take, and a turn that ended since stays. */
    check(turns: readonly EndedTurn[]): TurnsChecked {
        const { marks } = this.kept
        const changed = turns.filter(({ id, at }) => marks[id]?.at !== at).length
        const next = { ...this.kept, marks: turns.reduce((all, { id, at }) => checkYourTurn(all, id, at), marks) }
        if (next.marks !== marks) {
            if (!this.save(next)) return TURNS_NOT_SAVED
            this.unsaved = false
            this.adopt(next)
        }
        return changed > 0 ? turnsChanged(changed, turns.length) : { status: 'done' }
    }

    /** What a window kept before the marks lived here, once ever. False: the disk did not take it, and the window keeps its copy. */
    takeOver(raw: string, now: readonly SessionScreenStatus[]): boolean {
        if (this.kept.tookOver) return true
        const next = { marks: applyYourTurn(mergeYourTurn(this.kept.marks, parseYourTurn(raw)), now), tookOver: true }
        if (!this.save(next)) return false
        this.unsaved = false
        this.adopt(next)
        return true
    }

    private adopt(next: Kept): void {
        const isNew = next.marks !== this.kept.marks
        this.kept = next
        if (isNew) this.onChange(next.marks)
    }

    private load(): void {
        try {
            const saved = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Kept> | null
            const marks = marksFrom(saved?.marks)
            if (!marks) throw new Error('not a list of marks')
            this.kept = { marks, tookOver: saved?.tookOver === true }
        } catch (error) {
            if (code(error) !== 'ENOENT') this.setAside(error)
        }
    }

    private setAside(problem: unknown): void {
        console.error('[your-turn] could not read the file', code(problem))
        try {
            renameSync(this.file, this.file.replace(/\.json$/, `.damaged-${Date.now()}.json`))
        } catch (error) {
            this.isBlocked = true
            console.error('[your-turn] could not set it aside', code(error))
        }
    }

    private save(kept: Kept): boolean {
        if (this.isBlocked) return false
        const temp = `${this.file}.tmp`
        try {
            mkdirSync(dirname(this.file), { recursive: true })
            writeFileSync(temp, JSON.stringify(kept), { mode: OWNER_ONLY })
            renameSync(temp, this.file)
            return true
        } catch (error) {
            console.error('[your-turn] save failed', code(error))
            return false
        }
    }
}
