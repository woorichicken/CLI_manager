import { test, expect } from '@playwright/test'
import { phoneSessionMentions } from '../../src/main/phone/phoneMentions'
import { sessionMentionsFor } from '../../src/renderer/src/utils/sessionMentions'
import * as chatLib from '../../src/renderer/src/components/ChatView/chatLib'
import type { SessionRelation, Workspace } from '../../src/shared/types'

/**
 * T349 — fb-1205b chat, unit (no Electron).
 *
 *  952d50ec: an answer's metadata alone (`answerMeta`) — the session's name and link, its place, its time; no body.
 *   «Copy for agent» stays the metadata, a blank line, the answer, byte for byte.
 *  20c1c93b: «Comment in chat» (`commentInChat`) — the metadata, a blank line, the picked words quoted (`> `) line by
 *   line, a blank line for the comment; a long pick is cut (…).
 *  lead's decision: the `@` menu leaves out a hidden Autocron session (`hidden`) as the sidebar does
 *   (unlistedSessionIds) — the Mac's group and the phone's (the same function).
 */

const api = chatLib as unknown as Record<string, (...args: never[]) => unknown>

test.describe('T349 an answer\'s metadata (952d50ec)', () => {
    const input = { sessionName: 'Review: header', sessionId: '0123abcd-ffff-4000-8000-000000000000', at: '2026-12-05T01:02:00.000Z', answerNumber: 2, answerTotal: 3 }

    test('answerMeta is «Copy for agent» without the answer; Copy for agent is unchanged', () => {
        expect(typeof api.answerMeta).toBe('function')
        const answerMeta = api.answerMeta as unknown as (value: typeof input) => string
        const meta = answerMeta(input)
        const full = chatLib.answerForAgent({ ...input, answer: '\nHere is the plan.\n\n- one\n' })
        expect(full).toBe(`${meta}\n\nHere is the plan.\n\n- one`)
        expect(meta.split('\n')).toHaveLength(2)
        expect(meta.startsWith('From "Review: header" in CLI Manager · climanager://session/0123abcd\nAnswer 2 of 3 · answered ')).toBe(true)
        expect(meta).not.toContain('Here is the plan')
        // not all read, no time: one line
        expect(answerMeta({ sessionId: 'abcdef0123456789', at: null } as never)).toBe('From a session in CLI Manager · climanager://session/abcdef01')
    })

    test('commentInChat: metadata, the picked words quoted line by line, then a blank line for the comment', () => {
        expect(typeof api.commentInChat).toBe('function')
        const answerMeta = api.answerMeta as unknown as (value: typeof input) => string
        const commentInChat = api.commentInChat as unknown as (meta: typeof input, picked: string) => string
        const meta = answerMeta(input)
        expect(commentInChat(input, '  first line\n\nthird line  ')).toBe(`${meta}\n\n> first line\n>\n> third line\n\n`)
        // a long pick is cut so the box is not swamped
        const long = 'x'.repeat(5000)
        const block = commentInChat(input, long)
        const quoted = block.split('\n').find((line) => line.startsWith('> x')) ?? ''
        expect(quoted.length).toBeLessThan(long.length)
        expect(quoted.endsWith('…')).toBe(true)
        expect(block.endsWith('\n\n')).toBe(true)
    })
})

const ws = (id: string, name: string, createdAt: number, sessions: Array<{ id: string; name: string; hidden?: boolean }>): Workspace =>
    ({ id, name, path: `/tmp/${id}`, createdAt, sessions: sessions.map((s) => ({ ...s, createdAt })) }) as unknown as Workspace

test.describe('T349 the `@` menu leaves out hidden Autocron sessions', () => {
    const ME = 'me-0001'
    const workspaces = [
        ws('w-a', 'Alpha', 10, [
            { id: ME, name: 'Me' },
            { id: 'kid-1', name: 'Kid' },
            { id: 'cron-kid', name: 'Nightly report (cron)', hidden: true },
            { id: 'plain-1', name: 'Plain one' }
        ]),
        ws('w-b', 'Beta', 20, [
            { id: 'cron-run', name: 'Autocron run', hidden: true },
            { id: 'beta-1', name: 'Beta one' }
        ])
    ]
    // a hidden run this session opened would be first (Below): it is left out all the same
    const relations: SessionRelation[] = [
        { from: ME, to: 'kid-1', kind: 'opened', at: 1 },
        { from: ME, to: 'cron-kid', kind: 'opened', at: 2 }
    ]

    test('Mac: not listed, not found by name', () => {
        const ids = sessionMentionsFor({ relations, sessionId: ME, workspaces }).map((row) => row.id)
        expect(ids).toEqual(['kid-1', 'plain-1', 'beta-1'])
        expect(sessionMentionsFor({ relations, sessionId: ME, workspaces, query: 'autocron' })).toEqual([])
        expect(sessionMentionsFor({ relations, sessionId: ME, workspaces, query: 'nightly' })).toEqual([])
        // viewed recently does not bring it back
        expect(sessionMentionsFor({ relations, sessionId: ME, workspaces, viewedIds: ['cron-run'] }).map((row) => row.id)).not.toContain('cron-run')
    })

    test('phone: the same group', () => {
        const ids = phoneSessionMentions({ workspaces, relations, recentSessions: ['cron-run'], sessionId: ME, query: '' }).map((row) => row.id)
        expect(ids).toEqual(['kid-1', 'plain-1', 'beta-1'])
        expect(phoneSessionMentions({ workspaces, relations, recentSessions: [], sessionId: ME, query: 'cron' })).toEqual([])
    })
})
