import { test, expect } from '@playwright/test'
import { endChoice, endSessionPrompt } from '../../src/renderer/src/utils/endSessionPrompt'

/** T2184 — The question before a session ends says «stopped» only of what stops: another Mac's session, one another Mac opened here and the person's own tmux go on. */

const plain = { name: 'Shell' }
const owned = { name: 'Review', remote: { host: 'studio', via: 'daemon' as const, hostOwned: true as const } }
const theirs = { name: 'Build', fromOtherMac: { from: 'Laptop' } }
const tmux = { name: 'Logs', remote: { host: 'me@server', tmux: { socket: 'default' as const, name: 'main' } } }
const ours = { name: 'Agent', remote: { host: 'server', tmux: { socket: 'climanager' as const, name: 'clim-1' } } }
const opened = { name: 'Agent', remote: { host: 'studio', via: 'daemon' as const } }

test('T2184 one that runs on is closed, not ended', () => {
    for (const [session, where] of [[owned, 'on studio'], [theirs, 'for Laptop'], [tmux, 'in tmux on server']] as const) {
        const prompt = endSessionPrompt(session.name, [], true, 0, [session])!
        expect(prompt).toMatchObject({ title: 'Close Session', message: `Close “${session.name}”?`, detail: `It leaves this list and keeps running ${where}.`, buttons: ['Cancel', 'Close'] })
        expect([endChoice(prompt, 0), endChoice(prompt, 1)]).toEqual(['cancel', 'this'])
    }
})

test('T2184 one that stops with its end says so, wherever it runs', () => {
    for (const session of [plain, ours, opened]) {
        expect(endSessionPrompt(session.name, [], true, 0, [session])).toMatchObject({ message: `End “${session.name}”?`, detail: 'What runs in it is stopped, and it leaves the list.', buttons: ['Cancel', 'Terminate'] })
    }
})

test('T2184 with sessions under it, each line is true of the ones it is about', () => {
    const lines = (own: typeof plain, ...below: (typeof plain)[]): string[] => endSessionPrompt(own.name, below.map((one) => one.name), true, 0, [own, ...below])!.detail!.split('\n').slice(-2)
    const stopped = 'Its running processes will be terminated.'
    expect(lines(plain, plain)).toEqual(['End All stops whatever runs in it too.', stopped])
    expect(lines(owned, plain)).toEqual(['End All stops whatever runs in it too.', 'It leaves this list and keeps running on studio.'])
    expect(lines(plain, owned)).toEqual(['End All takes it off the list too; it keeps running.', stopped])
    expect(lines(plain, owned, tmux)).toEqual(['End All takes them off the list too; they keep running.', stopped])
    expect(lines(plain, owned, plain)).toEqual(['End All stops whatever runs in them too, but 1 of them only leaves the list and keeps running.', stopped])
    expect(lines(plain, owned, theirs, plain)).toEqual(['End All stops whatever runs in them too, but 2 of them only leave the list and keep running.', stopped])
})
