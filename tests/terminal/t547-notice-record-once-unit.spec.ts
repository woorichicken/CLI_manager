import { test, expect } from '@playwright/test'
import { NoticeStore } from '../../src/main/NoticeStore'

/**
 * T547 — a notice's record keeps «once» itself (PR #392 review, 12-17): a waiting reason written after the line was
 * sent or left in the box replaces nothing, for the notice line and for the release line.
 */

function fakeStore() {
    const data: Record<string, unknown> = {}
    return { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = JSON.parse(JSON.stringify(value))) }
}

test.describe('T547 a typed line keeps its record', () => {
    test('notice: sent, then a waiting reason — still sent; left, then sent — still left', () => {
        const notices = new NoticeStore(fakeStore())
        const notice = notices.create({ text: 'x', target: { all: true }, until: null, client: 'app' })!
        notices.noteSent(notice.id, 's1', 100)
        notices.noteWaiting(notice.id, 's1', 'not_running', 200)
        expect(notices.get(notice.id)!.sessions.s1).toEqual({ sentAt: 100 })
        notices.noteLeft(notice.id, 's2', 100)
        notices.noteWaiting(notice.id, 's2', 'working', 200)
        notices.noteSent(notice.id, 's2', 300)
        expect(notices.get(notice.id)!.sessions.s2).toEqual({ leftAt: 100 })
    })

    test('release: sent, then a waiting reason — still sent', () => {
        const notices = new NoticeStore(fakeStore())
        const notice = notices.create({ text: 'x', target: { all: true }, until: null, client: 'app' })!
        notices.noteSent(notice.id, 's1', 100)
        notices.release(notice.id, { to: ['s1'] }, 150)
        notices.noteReleaseSent(notice.id, 's1', 200)
        notices.noteReleaseWaiting(notice.id, 's1', 'awaiting_input', 300)
        expect(notices.get(notice.id)!.sessions.s1.release).toEqual({ sentAt: 200 })
        expect(notices.get(notice.id)!.sessions.s1.sentAt).toBe(100)
    })
})
