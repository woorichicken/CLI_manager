import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { appLog } from '../../src/main/appLog'
import { CHECKLISTS_KEY, ChecklistStore } from '../../src/main/ChecklistStore'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { FINISHED_REQUESTS_KEY, FinishedSessions, type FinishedSessionsDeps } from '../../src/main/FinishedSessions'
import { INBOX_KEY, INBOX_READ_RETENTION_MS, InboxStore } from '../../src/main/InboxStore'
import { NOTICE_COPIES_KEY, NOTICES_KEY, NoticeStore } from '../../src/main/NoticeStore'
import { RECENT_SESSIONS_KEY, RecentSessions } from '../../src/main/RecentSessions'
import { BOT_SESSION_RELATIONS_KEY, SESSION_RELATIONS_KEY, SessionRelations } from '../../src/main/SessionRelations'
import { SessionTabs } from '../../src/main/SessionTabs'
import * as tidying from '../../src/main/tidyAtStart'
import { SESSION_TABS_KEY } from '../../src/shared/sessionTabs'

/**
 * T1534 — before the first window opens, what sessions that are gone left behind is tidied up. A part of it that cannot be
 * saved (a full disk) keeps neither the others nor the window from coming, and is tidied up at the next start. The lines
 * run here are the ones in src/main/index.ts, on the real stores. T1534's other file is the app.
 */

type Data = Record<string, unknown>

const DAY_MS = 24 * 60 * 60 * 1000
const FULL_DISK = `ENOSPC: no space left on device, open '/Users/someone/config.json'`

function leftBehind(now = Date.now()): Data {
    const notice = (id: string, more = {}): object => ({ id, text: 'the plan', createdAt: now, target: { all: true }, until: null, client: 'cli', sessions: { a: { seenAt: 1 }, gone: { seenAt: 1 } }, ...more })
    return {
        workspaces: [
            { id: 'w', name: 'w', path: '/w', sessions: [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }] },
            { id: 'scratch', name: 'scratch', path: '/s', sessions: [], aiRegistration: { client: 'cli', since: 1, ephemeral: true } }
        ],
        [SESSION_RELATIONS_KEY]: [{ from: 'a', to: 'b', kind: 'opened', at: 1 }, { from: 'a', to: 'gone', kind: 'opened', at: 2 }],
        [BOT_SESSION_RELATIONS_KEY]: { sessions: { a: { key: 'bot:x', at: 1 }, gone: { key: 'bot:y', at: 1 } }, parked: {} },
        [RECENT_SESSIONS_KEY]: ['gone', 'a'],
        [SESSION_TABS_KEY]: { ids: ['a', 'gone'], activeId: 'a', previewIds: [] },
        [INBOX_KEY]: [
            { id: 'new', sessionId: 'a', kind: 'question', text: 'which one?', at: now, client: 'cli' },
            { id: 'read-long-ago', sessionId: 'a', kind: 'question', text: 'which one?', at: 1, readAt: now - INBOX_READ_RETENTION_MS - DAY_MS, client: 'cli' }
        ],
        [NOTICES_KEY]: [notice('n')],
        [NOTICE_COPIES_KEY]: [notice('copy', { origin: { mac: 'mac-b', name: 'Mini', version: 1 } })],
        [FINISHED_REQUESTS_KEY]: [{ parent: 'a', child: 'b', at: now }, { parent: 'a', child: 'gone', at: now }],
        [CHECKLISTS_KEY]: [{ id: 'c', title: 'c', items: [], createdAt: 1, updatedAt: 1, workspaceId: 'gone' }]
    }
}

/** The lines of src/main/index.ts between what waited to end and the badge. */
function linesOfTheStart(): string {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
    const lines = /endedSessions\.recover\(\)\n([\s\S]*?updateInboxBadge\(.*\))\n/.exec(source)![1]
    return lines.replaceAll(' as Workspace[] | undefined', '')
}

interface Start {
    data: Data
    /** The unread requests on the badge, set last of all. */
    badge: number | null
}

function start(before: Data, full: (key: string) => boolean = () => false, tellsParents = true): Start {
    const data = JSON.parse(JSON.stringify(before)) as Data
    const store = {
        get: (key: string) => (data[key] === undefined ? undefined : JSON.parse(JSON.stringify(data[key]))),
        set: (key: string, value: unknown) => {
            if (full(key)) throw Object.assign(new Error(FULL_DISK), { code: 'ENOSPC' })
            data[key] = JSON.parse(JSON.stringify(value))
        }
    }
    const inbox = new InboxStore(store)
    const checklists = new ChecklistStore(store)
    const started: Start = { data, badge: null }
    const parts: Record<string, unknown> = {
        store, inbox, checklists,
        endedSessions: { ids: () => [] },
        controlApiService: new ControlApiService({ store, checklists, terminals: { events: new EventEmitter() }, onEvent: () => {}, broadcast: () => {} } as unknown as ControlApiDeps),
        sessionRelations: new SessionRelations(store),
        recentSessions: new RecentSessions(store),
        sessionTabs: new SessionTabs(store),
        notices: new NoticeStore(store),
        noticeDelivery: { poke: () => {} },
        finishedSessions: new FinishedSessions({ store, enabled: () => tellsParents, tickMs: 60 * 60_000 } as unknown as FinishedSessionsDeps),
        everyInbox: () => inbox.list(),
        updateInboxBadge: (unread: number) => { started.badge = unread },
        ...tidying
    }
    try {
        new Function(...Object.keys(parts), linesOfTheStart())(...Object.values(parts))
    } finally {
        ;(parts.finishedSessions as FinishedSessions).stop()
    }
    return started
}

/** When a checklist lost its workspace is the time of the start. */
const kept = ({ data }: Start): Data => JSON.parse(JSON.stringify(data, (key, value) => (key === 'updatedAt' ? undefined : value)))

let dir: string
test.beforeEach(() => {
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 't1534-')), 'app-log')
    appLog.start({ dir, enabled: true, freeBytes: () => Infinity })
})
test.afterEach(() => {
    appLog.setEnabled(false)
    fs.rmSync(path.dirname(dir), { recursive: true, force: true })
})
const logged = (): Array<Record<string, unknown>> => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .flatMap((name) => fs.readFileSync(path.join(dir, name), 'utf8').trim().split('\n').map((line) => JSON.parse(line)))

test('T1534 with room on the disk all of it is tidied up, and nothing is logged', () => {
    const tidied = start(leftBehind())
    expect(JSON.stringify(tidied.data)).not.toMatch(/gone|scratch|read-long-ago/)
    expect(tidied.badge).toBe(1)
    expect(logged()).toEqual([])
})

/** `also`: saved after it in the same step, so it waits too. */
const PARTS: Array<{ key: string; step: string; also?: string; tellsParents?: boolean }> = [
    { key: 'workspaces', step: 'scratch-workspaces' },
    { key: SESSION_RELATIONS_KEY, step: 'relations', also: BOT_SESSION_RELATIONS_KEY },
    { key: BOT_SESSION_RELATIONS_KEY, step: 'relations' },
    { key: RECENT_SESSIONS_KEY, step: 'recent-sessions' },
    { key: SESSION_TABS_KEY, step: 'tabs' },
    { key: INBOX_KEY, step: 'inbox' },
    { key: NOTICES_KEY, step: 'notices', also: NOTICE_COPIES_KEY },
    { key: NOTICE_COPIES_KEY, step: 'notices' },
    { key: FINISHED_REQUESTS_KEY, step: 'finished' },
    { key: FINISHED_REQUESTS_KEY, step: 'finished-off', tellsParents: false },
    { key: CHECKLISTS_KEY, step: 'checklists' }
]
for (const { key, step, also, tellsParents = true } of PARTS) {
    test(`T1534 ${key} cannot be saved${tellsParents ? '' : ', telling parents switched off'}: the rest is tidied up, and this at the next start`, () => {
        const before = leftBehind()
        // nothing of it is gone: only the switch makes it write
        if (!tellsParents) before[FINISHED_REQUESTS_KEY] = [{ parent: 'a', child: 'b', at: Date.now() }]
        const whole = kept(start(before, undefined, tellsParents))

        const partly = start(before, (asked) => asked === key, tellsParents)
        expect(partly.badge).not.toBeNull()
        expect(partly.data[key]).toEqual(before[key])
        const waits = kept({ data: before, badge: null })
        expect(kept(partly)).toEqual({ ...whole, [key]: waits[key], ...(also ? { [also]: waits[also] } : {}) })
        expect(logged()).toEqual([expect.objectContaining({ event: 'not-tidied-at-start', step, code: 'ENOSPC' })])
        expect(JSON.stringify(logged())).not.toMatch(/no space|someone|config\.json/)

        expect(kept(start(partly.data, undefined, tellsParents))).toEqual(whole)
    })
}

test('T1534 nothing can be saved: the start goes on to its end, every part is logged, and the next start tidies up', () => {
    const before = leftBehind()
    const full = start(before, () => true)
    expect(full.data).toEqual(before)
    expect(full.badge).toBe(1)
    expect(logged().map(({ step }) => step)).toEqual(['scratch-workspaces', 'relations', 'recent-sessions', 'tabs', 'inbox', 'notices', 'finished', 'checklists'])
    expect(kept(start(full.data))).toEqual(kept(start(before)))
})
