import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { TerminalManager } from './fixtures/terminal-manager'

/**
 * T2128 — closing a session, or quitting, after its shell has already ended. The shells are made up and end a process the
 * way node-pty does: `process.kill` with the number the shell had. No real signal is sent.
 */
test.describe('T2128 a shell that already ended', () => {
    const real = process.kill
    let signalled: number[]

    test.beforeEach(() => {
        signalled = []
        process.kill = ((pid: number) => { signalled.push(pid); return true }) as typeof process.kill
    })
    test.afterEach(() => { process.kill = real })

    const shell = (pid: number, more: object = {}) => {
        const source = new EventEmitter()
        return {
            pid,
            onData: (cb: (text: string) => void) => source.on('data', cb),
            onExit: (cb: (exit: { exitCode: number; hostLost?: boolean }) => void) => source.on('exit', cb),
            kill: () => void process.kill(pid, 'SIGHUP'),
            end: (exit: { exitCode: number; hostLost?: boolean } = { exitCode: 0 }) => source.emit('exit', exit),
            ...more
        }
    }
    const inApp = (terminals: InstanceType<typeof TerminalManager>, id: string, pid: number) => {
        const pty = shell(pid)
        terminals['registerPty'](id, pty, 80, 24, true)
        return pty
    }

    test('closing its session signals nothing', () => {
        const terminals = new TerminalManager()
        inApp(terminals, 'ended', 9001).end()
        terminals.killTerminal('ended')
        expect(signalled).toEqual([])
        expect(terminals.hasTerminal('ended')).toBe(false)
    })

    for (const keepDaemonPtys of [false, true]) test(`quitting ${keepDaemonPtys ? 'for an update ' : ''}signals only the shells still running`, async () => {
        const terminals = new TerminalManager()
        inApp(terminals, 'ended', 9001).end({ exitCode: 1 })
        inApp(terminals, 'running', 9002)
        await terminals.killAll({ keepDaemonPtys })
        expect(signalled).toEqual([9002])
        expect(terminals.getTerminalCount()).toBe(0)
    })

    test('a running shell ends once, however often its session is closed', () => {
        const terminals = new TerminalManager()
        const pty = inApp(terminals, 'running', 9002)
        terminals.killTerminal('running')
        pty.end()
        terminals.killTerminal('running')
        expect(signalled).toEqual([9002])
    })

    test('a session opened again closes its new shell, also when the old one is heard to end late', () => {
        const terminals = new TerminalManager()
        const old = inApp(terminals, 's', 9001)
        terminals.killTerminal('s')
        inApp(terminals, 's', 9003)
        old.end()
        terminals.killTerminal('s')
        expect(signalled).toEqual([9001, 9003])
    })

    test('a shell in the terminal daemon is ended also after its connection was lost: it may still run there', () => {
        const terminals = new TerminalManager()
        let asked = 0
        for (const id of ['lost', 'said']) {
            const pty = shell(9004, { owner: 'daemon', gen: 'g', kill: () => { asked++ } })
            terminals['registerPty'](id, pty, 80, 24, false)
            pty.end(id === 'lost' ? { exitCode: -1, hostLost: true } : { exitCode: 0 })
        }
        terminals.killTerminal('lost')
        terminals.killTerminal('said')
        expect(asked).toBe(2)
        expect(signalled).toEqual([])
    })
})
