import { EventEmitter } from 'events'
import { mkdtempSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { expect, test } from '@playwright/test'
import { ScrollbackStore } from '../../src/main/ScrollbackStore'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { scrollback } from './fixtures/scrollback'

test('T1304 a session closed while its history is being read leaves no file behind', async () => {
    const { store, print, hold, close, dir, file } = scrollback()
    print('a', 'secret plans')
    print('b', 'stays')
    const release = hold('a')
    const save = store.saveDirty()
    close('a')
    release()
    await save
    expect(file('b')).toBe('stays')
    expect(readdirSync(dir)).toEqual(['b.ans'])
})

test('T1304 the same with the real screen mirror, which still hands over the text it was asked for', async () => {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 't1304-')), 'scrollback')
    const terminals = { events: new EventEmitter(), getSize: () => ({ cols: 80, rows: 24 }), hasTerminal: () => true }
    const mirror = new TerminalMirror(terminals as never)
    const store = new ScrollbackStore(dir, terminals as never, mirror, () => new Set(['a', 'b']))
    for (const id of ['a', 'b']) {
        terminals.events.emit('created', id, 80, 24)
        terminals.events.emit('output', id, `history of ${id}\r\n`)
    }
    const save = store.saveDirty()
    mirror.detach('a')
    store.forget('a')
    await save
    expect(readdirSync(dir)).toEqual(['b.ans'])
})

test('T1304 what a failed save left of a closed session goes too, at its closing or at the next start', async () => {
    const { store, print, close, dir } = scrollback()
    print('a', 'one')
    print('b', 'one')
    await store.saveDirty()
    const notOurs = ['my notes.ans.tmp', 'notes.tmp']
    for (const name of ['a.ans.tmp', 'b.ans.tmp', 'closed-before.ans.tmp', ...notOurs]) writeFileSync(path.join(dir, name), 'half a hist')
    close('a')
    expect(readdirSync(dir).sort()).toEqual(['b.ans', 'b.ans.tmp', 'closed-before.ans.tmp', ...notOurs])
    store.prune()
    expect(readdirSync(dir).sort()).toEqual(['b.ans', 'b.ans.tmp', ...notOurs])
})
