import { expect, test } from '@playwright/test'
import { scrollback } from './fixtures/scrollback'

test('T1303 a save asked for while one runs holds what was printed since that one began', async () => {
    const { store, print, hold, file } = scrollback()
    print('a', 'one ')
    print('b', 'one ')
    const release = hold('b')
    void store.saveDirty()
    await expect.poll(() => file('a')).toBe('one ')
    print('a', 'last words')

    const onQuit = store.saveDirty()
    release()
    await onQuit
    expect(file('a')).toBe('one last words')
    expect(file('b')).toBe('one ')
})

test('T1303 any number of saves asked for meanwhile make one more round', async () => {
    const { store, print, hold, file, reads } = scrollback()
    print('a', 'one ')
    const release = hold('a')
    const first = store.saveDirty()
    print('a', 'two')
    const waiting = [store.saveDirty(), store.saveDirty(), store.saveDirty()]
    release()
    await Promise.all([first, ...waiting])
    expect(file('a')).toBe('one two')
    expect(reads).toEqual(['a', 'a'])
})
