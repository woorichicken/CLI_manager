import { EventEmitter } from 'events'
import { existsSync, mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { expect, test } from '@playwright/test'
import { EndedSessions } from '../../src/main/EndedSessions'
import { ScrollbackStore } from '../../src/main/ScrollbackStore'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import type { Workspace } from '../../src/shared/types'

/**
 * T1523 — «Undo After Ending a Session» (decision 0036) and the history on disk: a session that waits for Undo is in
 * no list, so a save that runs meanwhile passes it over. What it had printed is saved once it is listed again, and is
 * looked at no more once it is closed. The real EndedSessions and TerminalMirror, the close in the app's order.
 */

function app() {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 't1523-')), 'scrollback')
    let config: Record<string, unknown> = {
        workspaces: [{ id: 'w', name: 'w', path: '/w', sessions: ['a', 'b'].map((id) => ({ id, name: id })) }]
    }
    const settings = {
        get: (key: string) => structuredClone(config[key]),
        set: (key: string, value: unknown) => { config = { ...config, [key]: structuredClone(value) } }
    }
    const listed = (): Set<string> => new Set((settings.get('workspaces') as Workspace[]).flatMap((w) => w.sessions.map((s) => s.id)))
    const terminals = { events: new EventEmitter(), getSize: () => ({ cols: 80, rows: 24 }), hasTerminal: () => true }
    const mirror = new TerminalMirror(terminals as never)
    const looked: string[] = []
    const snapshot = mirror.snapshot.bind(mirror)
    mirror.snapshot = (id, options) => { looked.push(id); return snapshot(id, options) }
    const store = new ScrollbackStore(dir, terminals as never, mirror, listed)
    const print = (id: string, text: string): void => void terminals.events.emit('output', id, `${text}\r\n`)
    const ended = new EndedSessions({
        store: settings,
        enabled: () => true,
        close: (id) => {
            mirror.detach(id)
            store.forget(id)
            const workspaces = settings.get('workspaces') as Workspace[]
            settings.set('workspaces', workspaces.map((w) => ({ ...w, sessions: w.sessions.filter((s) => s.id !== id) })))
        },
        setRelationsAside: () => undefined,
        bringRelationsBack: () => undefined,
        writeMemo: () => undefined,
        restored: () => undefined,
        changed: () => undefined,
        waitMs: 60_000
    })
    for (const id of ['a', 'b']) terminals.events.emit('created', id, 80, 24)
    return {
        dir, store, ended, print, looked, listed,
        file: (id: string) => { const file = path.join(dir, `${id}.ans`); return existsSync(file) ? readFileSync(file, 'utf8') : null }
    }
}

test('T1523 a session put back by Undo has the lines a save had passed over', async () => {
    const { store, ended, print, file } = app()
    print('a', 'saved before')
    await store.saveDirty()
    print('a', 'the last line')
    ended.end('w', 'a')
    await store.saveDirty()
    await store.saveDirty()
    expect(file('a')).toContain('saved before')
    expect(file('a')).not.toContain('the last line')

    ended.undo('a')
    await store.saveDirty()
    expect(file('a')).toContain('the last line')
})

test('T1523 a session nobody put back leaves no file, also when the app quits meanwhile', async () => {
    const { store, ended, print, file, listed } = app()
    print('a', 'over')
    print('b', 'goes on')
    await store.saveDirty()
    print('a', 'more')
    ended.end('w', 'a')
    await store.saveDirty()
    ended.finishAll()
    await store.saveDirty()
    expect(listed()).toEqual(new Set(['b']))
    expect(file('a')).toBeNull()
    expect(file('b')).toContain('goes on')
})

test('T1523 a closed session is not looked at again, though its shell printed while it went', async () => {
    const { store, ended, print, file, looked } = app()
    ended.end('w', 'a')
    ended.finish('a')
    print('a', 'logout')
    await store.saveDirty()
    const waiting = (store as unknown as { dirty: Set<string> }).dirty
    expect([...waiting]).toEqual([])
    expect(looked).not.toContain('a')
    expect(file('a')).toBeNull()
})
