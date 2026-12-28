import { test, expect } from '@playwright/test'
import { ApiInputLog, MAX_PER_SESSION, inputHash } from '../../src/main/ApiInputLog'
import type { ConversationTurn } from '../../src/shared/conversation'

const at = Date.now()
const text = 'Check the last change'
const echo = (offset: number): ConversationTurn => ({
    role: 'user', ts: new Date(at + offset).toISOString(), parts: [{ kind: 'text', text }]
})

test('T1910 the same receipt read back from the host cannot label a later human echo', () => {
    const log = new ApiInputLog(null)
    log.note('s', text, { callerId: 'a', callerName: 'Plan', client: 'clim' }, at)
    const copy = { ...log.entries('s')[0], fromName: 'Renamed' }
    const marked = log.mark('s', [echo(5000), echo(6000)], undefined, 'claude', [copy])
    expect(marked.map(turn => turn.via?.kind)).toEqual(['api', undefined])
    log.note('s', text, { callerId: 'a', client: 'clim' }, at + 3000)
    expect(log.mark('s', [echo(5000), echo(6000), echo(7000)], undefined, 'claude', [copy])
        .map(turn => turn.via?.kind)).toEqual(['api', 'api', undefined])
})

test('T1910 host receipts are idempotent and retain the newest entries regardless of arrival order', () => {
    const log = new ApiInputLog(null)
    const entry = { h: inputHash(text), at, client: 'notice' }
    expect(log.receive('s', entry)).toBe(true)
    expect(log.receive('s', { ...entry })).toBe(false)
    expect(log.entries('s')).toEqual([entry])
    for (let i = 1; i < MAX_PER_SESSION; i++) log.note('s', text, { client: 'clim' }, at + i)
    log.receive('s', { ...entry, at: at - 1 })
    expect(log.entries('s')).toHaveLength(MAX_PER_SESSION)
    expect(log.entries('s')[0]).toEqual(entry)
})
