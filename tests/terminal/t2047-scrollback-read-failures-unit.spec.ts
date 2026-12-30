import { EventEmitter } from 'events'
import { existsSync, mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { expect, test } from '@playwright/test'
import { ScrollbackStore } from '../../src/main/ScrollbackStore'
import { TerminalMirror } from '../../src/main/TerminalMirror'

function setup(ids: string[]) {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 't2047-')), 'scrollback')
    const terminals = { events: new EventEmitter(), getSize: () => ({ cols: 80, rows: 24 }), hasTerminal: () => true }
    const mirror = new TerminalMirror(terminals as never)
    const store = new ScrollbackStore(dir, terminals as never, mirror, () => new Set(ids))
    for (const id of ids) terminals.events.emit('created', id, 80, 24)
    const print = (id: string, text: string): void => void terminals.events.emit('output', id, `${text}\r\n`)
    const file = (id: string): string | null => {
        const p = path.join(dir, `${id}.ans`)
        return existsSync(p) ? readFileSync(p, 'utf8') : null
    }
    return { mirror, store, print, file }
}

test('T2047 one failing mirror read does not stop other sessions, retries next round, and lets quitting finish', async () => {
    const { mirror, store, print, file } = setup(['a', 'b'])
    const realSnapshot = mirror.snapshot.bind(mirror)
    let failOnce = true
    mirror.snapshot = (id, options) => {
        if (id === 'a' && failOnce) {
            failOnce = false
            return Promise.reject(new Error('pending output exceeded limit'))
        }
        return realSnapshot(id, options)
    }

    print('a', 'from a')
    print('b', 'from b')
    await expect(store.saveDirty()).resolves.toBeUndefined()

    expect(file('a')).toBeNull()
    expect(file('b')).toContain('from b')

    await store.saveDirty()
    expect(file('a')).toContain('from a')
})

test('T2047 a session forgotten while its mirror read fails is not retried in the next round', async () => {
    const { mirror, store, print, file } = setup(['a', 'b'])
    const realSnapshot = mirror.snapshot.bind(mirror)
    const calls: string[] = []
    let failA: (err: Error) => void = () => {}
    let holdA = true
    mirror.snapshot = (id, options) => {
        calls.push(id)
        if (id === 'a' && holdA) {
            holdA = false
            return new Promise((_, reject) => { failA = reject })
        }
        return realSnapshot(id, options)
    }

    print('a', 'secret')
    print('b', 'stays')
    const save = store.saveDirty()
    store.forget('a')
    failA(new Error('read failed'))
    await expect(save).resolves.toBeUndefined()

    expect(file('a')).toBeNull()
    expect(file('b')).toContain('stays')

    await store.saveDirty()
    expect(calls).toEqual(['a', 'b'])
    expect(file('a')).toBeNull()
})
