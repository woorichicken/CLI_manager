import { test, expect } from '@playwright/test'
import { daysLeft, noticeForAgent, untilForDays } from '../../src/renderer/src/components/Notices/noticeFormat'
import type { NoticeView } from '../../src/shared/types'

/** T944 — what a notice's «Copy for agent» says (4cd2d872), and the days its edit form starts from (ef8742af). */

const ID = 'n-0123'
const view = (extra: Partial<NoticeView> = {}): NoticeView => ({
    id: ID, text: 'Open new work on june.\nLinks open there too.', target: { roles: ['lead'] }, targetLabel: 'role lead', until: '2026-12-25', prefix: '[Notice · until 12-25]',
    status: 'active', createdAt: 1, updatedAt: 1, client: 'app', createdBy: null, createdByName: null, releasedAt: null, releaseText: null, sessions: [], from: null, macs: [], ...extra
})

test('T944 the copy has the words, who, until when, the id and how to change it', () => {
    const text = noticeForAgent(view())
    for (const part of ['Open new work on june.\nLinks open there too.', 'For: role lead', 'Until: 2026-12-25, that day included', `Notice id: ${ID}`, `PATCH /v1/notices/${ID}`, `clim notice release ${ID}`]) expect(text).toContain(part)
})

test('T944 chosen sessions are named with their links; another Mac is named; an ended notice offers no change', () => {
    const chosen = noticeForAgent(view({
        from: 'Mac mini', until: null, target: { sessionIds: ['abcdef0123', 'gone000000'] }, targetLabel: '2 sessions',
        sessions: [{ sessionId: 'abcdef0123', name: '이벤트 팀장', workspaceName: 'W', state: 'sent' }]
    }))
    expect(chosen).toContain('made on Mac mini')
    expect(chosen).toContain('- 이벤트 팀장 (climanager://session/abcdef01)')
    expect(chosen).toContain('- closed session (climanager://session/gone0000)')
    expect(chosen).toContain('Until: until released')
    const ended = noticeForAgent(view({ status: 'released' }))
    expect(ended).toContain('Until: released')
    expect(ended).not.toContain('PATCH')
})

test('T944 days left is the days field that gives the same last day', () => {
    const now = new Date(2026, 11, 30, 23, 50)
    for (const days of [1, 2, 3, 90, 366]) expect(daysLeft(untilForDays(days, now), now)).toBe(days)
})
