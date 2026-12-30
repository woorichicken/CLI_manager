import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'fs'
import path from 'path'
import { TerminalManager } from './TerminalManager'
import { TerminalMirror } from './TerminalMirror'

/**
 * Writes each terminal's history to disk so a force-quit does not take it
 * along. The mirror (main process) is the source; the renderer may already be
 * gone when it matters.
 *
 * Only terminals that printed something since the last save are written.
 * Measured 2026-10-13: a full 2000-line mirror at 200 columns serializes in
 * ~14ms to ~370KB, and the write takes ~0.4ms — so a busy session costs about
 * 0.05% CPU at this interval. A force-quit loses at most this much output.
 */
const SAVE_INTERVAL_MS = 30_000

const FILE_SUFFIX = '.ans'
/** A save writes here first. One that failed, or that the app was killed in, leaves it behind. */
const TMP_SUFFIX = '.tmp'

/** Terminal ids are UUIDs; anything else must never become a file name. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/
/** The files of this store, with the terminal's id. */
const OWN_FILE = /^([A-Za-z0-9_-]{1,128})\.ans(?:\.tmp)?$/

export interface SavedHistory {
    data: string
    savedAt: number
}

export class ScrollbackStore {
    private readonly dirty = new Set<string>()
    private timer: NodeJS.Timeout | null = null
    private saving: Promise<void> | null = null
    /** The round that starts when the one under way ends. */
    private next: Promise<void> | null = null
    /** Sessions closed since the round began: a mirror being read then still hands over its text. */
    private readonly forgotten = new Set<string>()

    /**
     * @param keptIds ids whose history is worth keeping — the sessions in the
     *   sidebar. Loop and other transient terminals are skipped.
     */
    constructor(
        private readonly dir: string,
        terminals: TerminalManager,
        private readonly mirror: TerminalMirror,
        private readonly keptIds: () => Set<string>,
        private readonly intervalMs: number = SAVE_INTERVAL_MS
    ) {
        terminals.events.on('output', (id) => this.dirty.add(id))
    }

    start(): void {
        if (this.timer) return
        this.timer = setInterval(() => void this.saveDirty(), this.intervalMs)
        this.timer.unref?.()
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
    }

    /** The terminal's history changed without printing (Cmd+K). */
    markDirty(id: string): void {
        this.dirty.add(id)
    }

    /** Saves every terminal that printed until now. Calls while a round runs share the one after it: that one has read some already. */
    saveDirty(): Promise<void> {
        if (this.saving) {
            this.next ??= this.saving.catch(() => undefined).then(() => {
                this.next = null
                return this.saveDirty()
            })
            return this.next
        }
        this.saving = this.run().finally(() => {
            this.saving = null
        })
        return this.saving
    }

    load(id: string): SavedHistory | null {
        const file = this.fileFor(id)
        if (!file || !existsSync(file)) return null
        try {
            return { data: readFileSync(file, 'utf8'), savedAt: statSync(file).mtimeMs }
        } catch (e) {
            console.warn(`[ScrollbackStore] could not read ${id}:`, e)
            return null
        }
    }

    /** The session is gone; its history must not outlive it. */
    forget(id: string): void {
        this.dirty.delete(id)
        this.forgotten.add(id)
        const file = this.fileFor(id)
        if (!file) return
        for (const name of [file, file + TMP_SUFFIX]) {
            try {
                unlinkSync(name)
            } catch {
                // never saved, or no save failed
            }
        }
    }

    /** Removes histories of sessions that no longer exist (deleted while the app was closed, say). */
    prune(): void {
        if (!existsSync(this.dir)) return
        const kept = this.keptIds()
        for (const name of readdirSync(this.dir)) {
            const id = OWN_FILE.exec(name)?.[1]
            if (!id || kept.has(id)) continue
            try {
                unlinkSync(path.join(this.dir, name))
            } catch {
                // already gone
            }
        }
    }

    private async run(): Promise<void> {
        const ids = [...this.dirty]
        this.dirty.clear()
        this.forgotten.clear()
        if (ids.length === 0) return

        let kept: Set<string>
        try {
            kept = this.keptIds()
            mkdirSync(this.dir, { recursive: true })
        } catch (e) {
            console.warn('[ScrollbackStore] nothing could be saved now:', e)
            for (const id of ids) this.dirty.add(id)
            return
        }
        for (const id of ids) {
            const file = this.fileFor(id)
            if (!file) continue
            if (!kept.has(id)) {
                // Undo can list it again without another line printed; a closed session has no mirror any more
                if (this.mirror.has(id)) this.dirty.add(id)
                continue
            }
            try {
                const snapshot = await this.mirror.snapshot(id, { forDisk: true })
                if (snapshot === null || this.forgotten.has(id)) continue
                // Write-then-rename: a force-quit mid-write leaves the previous file intact.
                writeFileSync(file + TMP_SUFFIX, snapshot.data)
                renameSync(file + TMP_SUFFIX, file)
            } catch (e) {
                console.warn(`[ScrollbackStore] could not save ${id}:`, e)
                if (!this.forgotten.has(id)) this.dirty.add(id)
            }
            // Serializing blocks the main process; let terminal output through between sessions.
            await new Promise((resolve) => setImmediate(resolve))
        }
    }

    private fileFor(id: string): string | null {
        return SAFE_ID.test(id) ? path.join(this.dir, id + FILE_SUFFIX) : null
    }
}
