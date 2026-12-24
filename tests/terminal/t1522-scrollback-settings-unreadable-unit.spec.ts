import { expect, test } from '@playwright/test'
import { scrollback } from './fixtures/scrollback'

/**
 * T1522 — a history save reads the list of sessions from the settings file. When that fails for a moment, what waited
 * is saved the next time, and the save still comes to an end: quitting and installing an update wait for it.
 */

const BROKEN = new SyntaxError('Unexpected end of JSON input')

test('T1522 a save while the settings cannot be read is made up for, and lets the app quit', async () => {
    const { store, print, settingsFail, file } = scrollback()
    print('a', 'one ')
    print('b', 'kept')
    settingsFail(BROKEN)
    await expect(store.saveDirty()).resolves.toBeUndefined()
    expect(file('a')).toBeNull()

    print('a', 'two')
    settingsFail(null)
    await store.saveDirty()
    expect(file('a')).toBe('one two')
    expect(file('b')).toBe('kept')
})

test('T1522 the save asked for at quit, behind one under way, comes to an end too', async () => {
    const { store, print, hold, settingsFail, file } = scrollback()
    print('a', 'one ')
    const release = hold('a')
    const underWay = store.saveDirty()
    print('a', 'last words')
    const onQuit = store.saveDirty()
    settingsFail(BROKEN)
    release()
    await underWay
    await expect(onQuit).resolves.toBeUndefined()
    expect(file('a')).toBe('one ')

    settingsFail(null)
    await store.saveDirty()
    expect(file('a')).toBe('one last words')
})

test('T1522 a session closed while its history waited for readable settings leaves no file behind', async () => {
    const { store, print, close, settingsFail, file } = scrollback()
    print('a', 'one')
    print('b', 'stays')
    settingsFail(BROKEN)
    await expect(store.saveDirty()).resolves.toBeUndefined()
    close('a')
    settingsFail(null)
    await store.saveDirty()
    expect(file('a')).toBeNull()
    expect(file('b')).toBe('stays')
})
