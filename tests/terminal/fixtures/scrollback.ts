import { EventEmitter } from 'events'
import { existsSync, mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { ScrollbackStore } from '../../../src/main/ScrollbackStore'

/** A mirror whose text each test sets, and whose answers for one terminal it can hold back. */
export function scrollback(dir = path.join(mkdtempSync(path.join(tmpdir(), 'scrollback-')), 'scrollback')) {
    const events = new EventEmitter()
    const screens = new Map<string, string>()
    const held = new Map<string, Promise<void>>()
    const kept = new Set<string>()
    const reads: string[] = []
    let unreadable: Error | null = null
    const mirror = {
        has: (id: string) => screens.has(id),
        snapshot: async (id: string) => {
            reads.push(id)
            const data = screens.get(id)
            await held.get(id)
            return data === undefined ? null : { data, cols: 80, rows: 24 }
        }
    }
    const store = new ScrollbackStore(dir, { events } as never, mirror as never, () => {
        if (unreadable) throw unreadable
        return new Set(kept)
    })
    const hold = (id: string): (() => void) => {
        let release = (): void => {}
        held.set(id, new Promise((resolve) => { release = () => { held.delete(id); resolve() } }))
        return release
    }
    return {
        dir, store, hold, reads,
        print: (id: string, text: string) => { kept.add(id); screens.set(id, (screens.get(id) ?? '') + text); events.emit('output', id) },
        /** The settings file cannot be read (`null`: it can again). */
        settingsFail: (error: Error | null) => { unreadable = error },
        close: (id: string) => { kept.delete(id); screens.delete(id); store.forget(id) },
        file: (id: string) => { const file = path.join(dir, `${id}.ans`); return existsSync(file) ? readFileSync(file, 'utf8') : null }
    }
}
