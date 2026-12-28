import { test, expect } from '@playwright/test'
import type { ConversationTurn } from '../../src/shared/conversation'
import { messageRows, groupRows } from '../../src/renderer/src/components/ChatView/messageRows'
import { apiReplyTurns } from '../../src/renderer/src/components/ChatView/chatLib'
import { previewMessage, type HideRule } from '../../src/shared/chatVisibility'
import { withChangedSettings, type UserSettings } from '../../src/shared/types'

const prompt = (text: string, client?: string): ConversationTurn => ({
    role: 'user', ts: null, parts: [{ kind: 'text', text }], ...(client ? { via: { kind: 'api', client, from: 'Team' } } : {})
})
const reply: ConversationTurn = { role: 'assistant', ts: null, parts: [{ kind: 'text', text: 'Yes' }] }
const rule: HideRule = { id: 'a', text: 'build', name: 'Build', enabled: true, match: 'contains', action: 'dim' }

test('T1898 six kinds, mixed parts, reply boundaries, earlier pages and temporary filters', () => {
    const turns: ConversationTurn[] = [
        prompt('[Notice] n'), prompt('start', 'notice'), reply,
        { ...prompt('unrelated'), parts: [{ kind: 'hook', text: 'context' }, ...prompt('unrelated').parts] },
        reply, prompt('finish', 'finished'), prompt('scheduled', 'autocron'), prompt('api', 'clim'),
        { role: 'user', ts: null, parts: [{ kind: 'task_result', tasks: [] }] }, reply, prompt('now'), reply
    ]
    const messageVisibility = { other: 'dim', hook: 'hide', notice: 'hide', finished: 'show', autocron: 'hide', taskResult: 'show' } as const
    const rows = messageRows(turns, { messageVisibility })
    expect(rows.flat().map(row => row.decision.action)).toEqual(['show', 'hide', 'hide', 'hide', 'show', 'show', 'show', 'hide', 'dim', 'show', 'dim', 'show', 'show'])
    expect(messageRows(turns.slice(2), { messageVisibility })[0][0].decision.action).toBe('show')
    const filters = { onlyMine: false, hideAgents: false, hideBySettings: false, apiReplies: apiReplyTurns(turns) }
    expect(groupRows(rows, filters).filter(group => group[0].decision.action === 'hide').map(group => group.length)).toEqual([3, 1])
    expect(groupRows(rows, { ...filters, onlyMine: true }).flat().map(row => row.index)).toEqual([0, 3, 10])
    expect(groupRows(rows, { ...filters, hideAgents: true }).flat().map(row => row.index)).toEqual([0, 3, 3, 4, 10, 11])
})

test('T1898 rules match literal case, longest then order, even over a kind, without consuming the next prompt', () => {
    const more: HideRule = { ...rule, id: 'b', match: 'startsWith', text: '[build]', action: 'hide' }
    const same: HideRule = { ...more, id: 'c', match: 'contains', action: 'dim' }
    const prefs = { hideRules: [rule, more, same], messageVisibility: { notice: 'hide' as const } }
    expect(previewMessage(prefs, '[build] v1', 'notice').rule?.id).toBe('b')
    expect(previewMessage(prefs, 'a build', 'notice').action).toBe('dim')
    expect(previewMessage(prefs, '[Build] v2').action).toBe('show')
    expect(previewMessage({ hideRules: [same, more] }, '[build]').action).toBe('dim')
    expect(messageRows([prompt('[build] v1'), reply, prompt('ok'), reply], prefs).flat().map(row => row.decision.action)).toEqual(['hide', 'hide', 'show', 'show'])
})

test('T1898 unsaved changes and simultaneous script edits to different rules and kinds survive together', () => {
    const config = (hideRules: HideRule[], messageVisibility = {}) => ({ chat: { messageVisibility, hideRules } }) as UserSettings
    const local = config([{ ...rule, enabled: false }], { notice: 'hide' })
    const added = { ...rule, id: 'other', text: 'report' }
    const saved = config([rule, added], { hook: 'dim', notice: 'dim' })
    const merged = withChangedSettings(local, saved, ['chat'], config([rule]))
    expect(merged.chat?.hideRules).toEqual([{ ...rule, enabled: false }, added])
    expect(merged.chat?.messageVisibility).toMatchObject({ hook: 'dim', notice: 'hide' })
})
