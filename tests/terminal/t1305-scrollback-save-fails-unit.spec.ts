import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { expect, test } from '@playwright/test'
import { scrollback } from './fixtures/scrollback'

test('T1305 a save that could not make its folder is made up for, and lets the app quit', async () => {
    const parent = mkdtempSync(path.join(tmpdir(), 't1305-'))
    const dir = path.join(parent, 'scrollback')
    writeFileSync(dir, 'a file where the folder goes')
    const { store, print, file } = scrollback(dir)
    print('a', 'kept')
    await expect(store.saveDirty()).resolves.toBeUndefined()

    renameSync(dir, path.join(parent, 'moved'))
    await store.saveDirty()
    expect(file('a')).toBe('kept')
})

test('T1305 one terminal whose file cannot be written does not keep the others from theirs', async () => {
    const { store, print, file, dir } = scrollback()
    mkdirSync(path.join(dir, 'a.ans.tmp'), { recursive: true })
    print('a', 'kept')
    print('b', 'fine')
    await store.saveDirty()
    expect(file('a')).toBeNull()
    expect(file('b')).toBe('fine')
    renameSync(path.join(dir, 'a.ans.tmp'), path.join(dir, 'moved'))
    await store.saveDirty()
    expect(file('a')).toBe('kept')
})
