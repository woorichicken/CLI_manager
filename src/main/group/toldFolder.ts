import fs from 'fs'
import path from 'path'
import { readGroupTold, type GroupTold } from '../../shared/macGroup'

export const TOLD_POLL_MS = 2_000
const TOLD_NAME = /^[A-Za-z0-9-]{1,64}\.json$/
const TOLD_MAX_BYTES = 64 * 1024

/**
 * What another Mac of the person's wrote here over ssh (`<dir>/<that Mac>.json`), each once: a file is read, handed on and
 * removed. No Control API call takes one in (decision 0035): there only this Mac's own callers change its group.
 */
export class ToldFolder {
    private timer: ReturnType<typeof setInterval> | null = null

    constructor(private readonly dir: string, private readonly take: (told: GroupTold) => void, private readonly pollMs = TOLD_POLL_MS) {}

    start(): void {
        if (this.timer) return
        this.read()
        this.timer = setInterval(() => this.read(), this.pollMs)
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
    }

    read(): void {
        let names: string[]
        try {
            names = fs.readdirSync(this.dir)
        } catch {
            return
        }
        for (const name of names) {
            if (!TOLD_NAME.test(name)) continue
            const file = path.join(this.dir, name)
            const told = this.open(file)
            try {
                fs.rmSync(file, { force: true })
            } catch (error) {
                console.warn('[group] could not remove', file, error)
                continue
            }
            if (told && `${told.from}.json` === name) this.take(told)
            else console.warn('[group] a file there is not from one of the Macs:', name)
        }
    }

    private open(file: string): GroupTold | null {
        let handle: number | undefined
        try {
            // a link, a pipe or a device in its place is not read
            handle = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
            const stat = fs.fstatSync(handle)
            if (!stat.isFile() || stat.size > TOLD_MAX_BYTES || (process.getuid && stat.uid !== process.getuid())) return null
            return readGroupTold(JSON.parse(fs.readFileSync(handle, 'utf8')))
        } catch {
            return null
        } finally {
            if (handle !== undefined) fs.closeSync(handle)
        }
    }
}
