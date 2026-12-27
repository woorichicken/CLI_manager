import './fixtures/memory-local-storage'
import { expect, test } from '@playwright/test'
import type { Workspace, TerminalSession } from '../../src/shared/types'
import { batchRemoteConversations } from '../../src/main/RemoteTranscripts'
import * as view from '../../src/renderer/src/hooks/useSessionViewMode'

test('T1768 one host reply for 73 sessions saves and notifies once, repeated replies leave choices alone', async () => {
    const sessions: TerminalSession[] = Array.from({ length: 73 }, (_, n) => ({
        id: 'bulk-' + n, name: 'Session ' + n, cwd: '/', type: 'regular', remote: { host: 'mini' }
    }))
    const workspaces: Workspace[] = [{ id: 'ws', name: 'Work', path: '/', createdAt: 1, sessions }]
    let saves = 0
    let broadcasts = 0
    let writes = 0
    let notifications = 0
    const write = localStorage.setItem.bind(localStorage)
    localStorage.setItem = (key, value) => {
        if (key === 'session-view-modes' || key === 'session-terminal-view-ids') writes++
        write(key, value)
    }
    const unsubscribe = view.subscribeSessionViewMode(() => notifications++)
    try {
        const changed = batchRemoteConversations({
            workspaces: () => workspaces,
            save: () => saves++,
            remember: () => {},
            defaults: () => () => 'chat',
            publish: updates => {
                broadcasts++
                view.applyRemoteChatDefaults(updates, new Set())
            }
        })
        const reply = async (online: boolean) => {
            for (const { id } of sessions) changed(id, online ? { id: 'conversation-' + id, agent: 'claude' } : null, online ? 'ready' : 'empty')
            await Promise.resolve()
        }
        await reply(true)
        expect(sessions.filter(s => s.remote?.conversation && view.getSessionViewMode(s.id) === 'chat')).toHaveLength(sessions.length)
        const counts = () => ({ saves, broadcasts, writes, notifications })
        console.log('T1768', sessions.length, counts())
        expect(counts()).toEqual({ saves: 1, broadcasts: 1, writes: 1, notifications: 1 })
        await reply(true)
        expect(counts()).toEqual({ saves: 1, broadcasts: 1, writes: 1, notifications: 1 })
        const chosen = sessions[0].id
        view.setSessionViewMode(chosen, 'terminal')
        await reply(false)
        const removed = sessions.shift()!
        view.applyRemoteChatDefaults([], new Set())
        sessions.unshift({ ...removed, remote: { host: 'mini', via: 'daemon', hostOwned: true } })
        await reply(true)
        expect(view.getSessionViewMode(chosen)).toBe('terminal')
        expect(JSON.parse(localStorage.getItem('session-view-modes')!)[chosen]).toBe('terminal')
        expect(counts()).toEqual({ saves: 3, broadcasts: 3, writes: 3, notifications: 2 })
        const visible = new Set(sessions.map(s => s.id))
        view.syncVisibleRemoteViews(visible)
        expect(view.getSessionViewMode(sessions[1].id)).toBe('chat')
        view.noteRemoteTyping(sessions[1].id)
        view.syncVisibleRemoteViews(visible)
        expect(view.getSessionViewMode(sessions[2].id)).toBe('chat')
        expect(view.getSessionViewMode(sessions[1].id)).toBe('terminal')
        view.syncVisibleRemoteViews(new Set())
        expect(view.getSessionViewMode(sessions[1].id)).toBe('chat')
        expect(counts()).toEqual({ saves: 3, broadcasts: 3, writes: 3, notifications: 4 })
        expect(view.applyOpenInChat([{ id: chosen, remote: sessions[0].remote, openInChat: true }])).toEqual([])
    } finally {
        unsubscribe()
        localStorage.setItem = write
    }
})

test('T1768 a failed batch is retried with the next reply even if that conversation has not changed', async () => {
    const sessions: TerminalSession[] = ['one', 'two'].map(id => ({ id, name: id, type: 'regular', cwd: '/', remote: { host: 'mini' } }))
    const row: Workspace = { id: 'test', name: 'Test', path: '/', createdAt: 1, sessions }
    for (const fault of ['workspaces', 'defaults', 'save']) {
        let failed = false
        const check = (key: string) => {
            if (!failed && key === fault) {
                failed = true
                throw new Error(key)
            }
        }
        let stored = [row]
        const published: string[][] = []
        const changed = batchRemoteConversations({
            workspaces: () => { check('workspaces'); return structuredClone(stored) },
            defaults: () => { check('defaults'); return () => 'chat' },
            save: rows => { check('save'); stored = rows },
            remember: () => {},
            publish: updates => published.push(updates.map(update => update.sessionId))
        })
        changed('one', { agent: 'claude', id: 'first' }, 'ready')
        await Promise.resolve()
        expect(failed).toBe(true)
        expect(published).toHaveLength(0)
        changed('two', { agent: 'codex', id: 'second' }, 'ready')
        await Promise.resolve()
        expect(published).toEqual([['one', 'two']])
        expect(stored[0].sessions.map(session => session.remote?.conversation?.id)).toEqual(['first', 'second'])
    }
})

test('T1768 a view chosen in another window wins while a visible switch is deferred', () => {
    const sessionId = 'typed-in-grid'
    view.noteRemoteTyping(sessionId)
    view.applyRemoteChatDefaults([{ sessionId, defaultView: 'chat', openNow: true }], new Set([sessionId]))
    expect(view.getSessionViewMode(sessionId)).toBe('terminal')
    const saved = JSON.parse(localStorage.getItem('session-view-modes')!)
    localStorage.setItem('session-view-modes', JSON.stringify({ ...saved, [sessionId]: 'terminal' }))
    view.syncVisibleRemoteViews(new Set())
    expect(view.getSessionViewMode(sessionId)).toBe('terminal')
})

test('T1768 an unchanged host needs no second notification to recover a failed save', async () => {
    const session: TerminalSession = { id: 'unchanged', name: 'Test', type: 'regular', cwd: '/', remote: { host: 'mini' } }
    let calls = 0
    const published: string[] = []
    const changed = batchRemoteConversations({
        workspaces: () => [{ id: 'ws', name: 'Work', path: '/', createdAt: 1, sessions: [structuredClone(session)] }],
        defaults: () => () => 'chat',
        save: () => { if (++calls === 1) throw new Error('save') },
        remember: () => {},
        publish: updates => published.push(...updates.map(update => update.sessionId))
    })
    changed(session.id, { agent: 'codex', id: 'first' }, 'ready')
    await expect.poll(() => published).toEqual([session.id])
    expect(calls).toBe(2)
})

test('T1768 saves merge with disk without changing another session in this window', () => {
    const key = 'session-view-modes'
    const disk = () => JSON.parse(localStorage.getItem(key) ?? '{}')
    view.setSessionViewMode('local-here', 'terminal')
    localStorage.setItem(key, JSON.stringify({ ...disk(), 'local-here': 'chat' }))
    view.setSessionViewMode('other', 'chat')
    expect(view.getSessionViewMode('local-here')).toBe('terminal')
    expect(disk()['local-here']).toBe('chat')
    view.applyRemoteChatDefaults([{ sessionId: 'remote-new', defaultView: 'chat' }], new Set())
    expect(view.getSessionViewMode('local-here')).toBe('terminal')
    expect(disk()['local-here']).toBe('chat')

    const write = localStorage.setItem
    try {
        localStorage.setItem = () => { throw new Error('quota') }
        view.setSessionViewMode('other', 'terminal')
        view.setSessionViewMode('elsewhere', 'chat')
        expect(view.getSessionViewMode('other')).toBe('terminal')
    } finally {
        localStorage.setItem = write
    }
})
