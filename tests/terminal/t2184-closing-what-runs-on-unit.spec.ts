import { test, expect } from '@playwright/test'
import { endChoice, endSessionPrompt, terminateAllPrompt } from '../../src/renderer/src/utils/endSessionPrompt'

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
    expect(lines(owned, plain)).toEqual(['End All stops whatever runs in it.', '“Review” leaves this list and keeps running on studio.'])
    expect(lines(owned, plain, tmux)[0]).toBe('End All stops whatever runs in them, but 1 of them leaves the list and is not stopped.')
    expect(lines(plain, owned)).toEqual(['End All takes it off the list too; it is not stopped.', stopped])
    expect(lines(plain, owned, tmux)).toEqual(['End All takes them off the list too; they are not stopped.', stopped])
    expect(lines(plain, owned, plain)).toEqual(['End All stops whatever runs in them too, but 1 of them leaves the list and is not stopped.', stopped])
    expect(lines(plain, owned, theirs, plain)).toEqual(['End All stops whatever runs in them too, but 2 of them leave the list and are not stopped.', stopped])
})

test('T2184 with sessions under it, one that runs on is closed too: «End» is only of what stops', () => {
    const ask = (running: boolean, ...sessions: (typeof plain)[]): ReturnType<typeof endSessionPrompt> => endSessionPrompt(sessions[0].name, sessions.slice(1).map((one) => one.name), running, 0, sessions)
    for (const running of [true, false]) {
        expect(ask(running, owned, plain)).toMatchObject({ title: 'Close Session', message: 'Close “Review”?', buttons: ['Cancel', 'Close This Only', 'End All 2'] })
        expect(ask(running, owned, theirs, tmux)).toMatchObject({ title: 'Close Session', buttons: ['Cancel', 'Close This Only', 'Close All 3'] })
        expect(ask(running, owned, theirs)!.detail!.split('\n').slice(-3)).toEqual(['Close This Only leaves it running.', 'Close All takes it off the list too; it is not stopped.', '“Review” leaves this list and keeps running on studio.'])
        expect(ask(running, plain, owned)).toMatchObject({ title: 'End Session', message: 'End “Shell”?', buttons: ['Cancel', 'End This Only', 'End All 2'] })
    }
    const prompt = ask(true, owned, theirs)!
    expect([0, 1, 2].map((button) => endChoice(prompt, button))).toEqual(['cancel', 'this', 'all'])
})

test('T2184 a tmux with no connection up gets no line of its own: whether it still runs there is not known', () => {
    const detail = (own: typeof plain): string => endSessionPrompt(own.name, ['Shell'], false, 0, [own, plain])!.detail!
    expect(detail(tmux)).not.toContain('“Logs”')
    expect(detail(owned)).toContain('“Review” leaves this list and keeps running on studio.')
})

test('T2184 Terminate All of a workspace says which ones leave the list and go on', () => {
    const asks = 'Some terminals have running processes. Are you sure you want to terminate all?'
    const hidden = <T extends object>(session: T): T & { putAway: string } => ({ ...session, putAway: 'x' })
    expect(terminateAllPrompt([plain, ours], true)).toEqual({ title: 'Terminate All Terminals', message: asks })
    expect(terminateAllPrompt([hidden(plain), hidden(owned)], true)).toEqual({ title: 'Terminate All Terminals', message: `${asks} 1 of them is hidden. 1 of them leaves the list and is not stopped.` })
    expect(terminateAllPrompt([plain, owned, theirs], true).message).toBe(`${asks} 2 of them leave the list and are not stopped.`)
    expect(terminateAllPrompt([owned, theirs, hidden(tmux)], true)).toEqual({ title: 'Close All', message: 'Close all 3? They leave this list and are not stopped. 1 of them is hidden.' })
    expect(terminateAllPrompt([theirs], true).message).toBe('Close all 1? It leaves this list and is not stopped.')
})
