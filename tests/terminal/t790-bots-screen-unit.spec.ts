import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { describeSchedule } from '../../src/shared/cron'
import { BOT_TEXT_SHOWN_MAX, isHiddenBotEntry } from '../../src/shared/bots'
import { RemoteBots, parseRemoteBotCrons, parseRemoteBotDetails, parseRemoteBotMemory, REMOTE_BOT_CRONS_MAX } from '../../src/main/RemoteBots'
import { readBotDetails } from '../../src/main/botHomes'
import { applySettingsPatch } from '../../src/main/settingsApi'
import { RemoteApiError } from '../../src/main/RemoteControlApi'
import type { HostSessionsHost } from '../../src/main/HostSessions'
import type { UserSettings } from '../../src/shared/types'

/**
 * T790 — the bot screen (app tab `app:bots`, decision 0027 2026-12-22), Electron-less: a schedule in words, a bot's
 * home read for the screen (masked, cut, links refused), another Mac's details / jobs / memory read and checked again
 * here, Wake… · Undo · a job's Run now / Pause / Resume sent there, and `hiddenBots` taking `<host id>/<name>` for a
 * bot on another Mac.
 *
 * Fails on the code before this change: describeSchedule, readBotDetails, isHiddenBotEntry and RemoteBots.details …
 * do not exist, and the Settings API refuses `h-mini/event` in `hiddenBots`.
 */

const mini: HostSessionsHost = { target: 'macmini-june', hostId: 'h-mini', name: 'Mac mini' }
const json = (status: number, body: unknown): { status: number; body: Buffer } => ({ status, body: Buffer.from(JSON.stringify(body)) })

function remoteWith(answer: (method: string, route: string, body: unknown) => Promise<{ status: number; body: Buffer }>, apiOn = true) {
    const calls: string[] = []
    const remote = new RemoteBots({
        hosts: () => [mini],
        call: async (host, request) => {
            calls.push(`${host.target} ${request.method} ${request.path}${request.body === undefined ? '' : ` ${JSON.stringify(request.body)}`}`)
            return answer(request.method, request.path, request.body)
        },
        show: async () => true,
        apiOn: () => apiOn,
        now: () => 42
    })
    return { remote, calls }
}

test.describe('T790 bot screen (unit)', () => {
    test('a schedule in words', () => {
        const table: Array<[string, string]> = [
            ['0 8 * * *', 'Every day at 08:00'],
            ['30 7 * * *', 'Every day at 07:30'],
            ['0 9 * * 1-5', 'Weekdays at 09:00'],
            ['0 10 * * 1', 'Mondays at 10:00'],
            ['0 10 * * 7', 'Sundays at 10:00'],
            ['0 18 * * 1,4', 'Mondays and Thursdays at 18:00'],
            ['0 11 * * 0,6', 'Weekends at 11:00'],
            ['0 9 * * 2-4', 'Tuesday to Thursday at 09:00'],
            ['0 8,20 * * *', 'Every day at 08:00, 20:00'],
            ['*/30 * * * *', 'Every 30 minutes'],
            ['* * * * *', 'Every minute'],
            ['0 * * * *', 'Every hour'],
            ['15 * * * *', 'Every hour at :15'],
            ['5 */3 * * *', 'Every 3 hours at :05'],
            ['0 6 1 * *', 'Day 1 of every month at 06:00'],
            ['0 6 1,15 * *', 'Days 1, 15 of every month at 06:00'],
            ['@daily', 'Every day at 00:00'],
            ['@hourly', 'Every hour'],
            ['0 6 1 1 *', 'Cron 0 6 1 1 *'],
            ['0 6 1-7 * 1', 'Cron 0 6 1-7 * 1']
        ]
        for (const [expression, words] of table) expect(describeSchedule(expression), expression).toBe(words)
        expect(describeSchedule('61 8 * * *')).toMatch(/^Not a schedule: minute/)
    })

    test('hiddenBots takes a bot here or <host id>/<name> on another Mac — the Settings API too', () => {
        for (const good of ['event', 'h-mini/event', '0b9c3f2e-1d1c-4c43-9b7e-3a2f1e0d9c8b/content-bot']) expect(isHiddenBotEntry(good), good).toBe(true)
        for (const bad of ['Event', '/event', 'h-mini/', 'h mini/event', 'h-mini/Event', 'a/b/c', 'h-mini/none', 42, null]) expect(isHiddenBotEntry(bad), String(bad)).toBe(false)
        const settings = { hiddenBots: [] as string[] } as unknown as UserSettings
        const ok = applySettingsPatch(settings, { hiddenBots: ['event', 'h-mini/event', 'h-mini/event'] })
        expect(ok.ok).toBe(true)
        if (ok.ok) expect(ok.next.hiddenBots).toEqual(['event', 'h-mini/event'])
        const refused = applySettingsPatch(settings, { hiddenBots: ['h-mini/Bad'] })
        expect(refused.ok).toBe(false)
    })

    test('a home read for the screen: command, SOUL and MEMORY masked, long text cut, a link not followed', () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t790-bots-')))
        try {
            const home = path.join(root, 'scout')
            fs.mkdirSync(home)
            const key = ['sk', 'ant', 'api03', 'T790'.repeat(10)].join('-')
            fs.writeFileSync(path.join(home, 'SOUL.md'), `You are scout.\nANTHROPIC_API_KEY=${key}\n`)
            fs.writeFileSync(path.join(home, 'MEMORY.md'), 'x'.repeat(BOT_TEXT_SHOWN_MAX + 10))
            fs.writeFileSync(path.join(home, 'bot.json'), JSON.stringify({ command: 'codex --full-auto' }))
            const read = readBotDetails(root, 'scout')
            expect(read.command).toBe('codex --full-auto')
            expect(read.commandFromConfig).toBe(true)
            expect(read.soul?.text).toContain('You are scout.')
            expect(read.soul?.text).not.toContain(key)
            expect(read.soul?.truncated).toBe(false)
            expect(read.memory?.text.length).toBe(BOT_TEXT_SHOWN_MAX)
            expect(read.memory?.truncated).toBe(true)

            // no bot.json: the default; MEMORY.md a link: not read
            fs.rmSync(path.join(home, 'bot.json'))
            fs.rmSync(path.join(home, 'MEMORY.md'))
            const outside = path.join(root, 'elsewhere.md')
            fs.writeFileSync(outside, 'not the bot\'s')
            fs.symlinkSync(outside, path.join(home, 'MEMORY.md'))
            const again = readBotDetails(root, 'scout')
            expect(again.command).toBe('claude')
            expect(again.commandFromConfig).toBe(false)
            expect(again.memory).toBeNull()
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })

    test('another Mac\'s answers are checked again here', () => {
        const jobs = [
            { id: 'c1', name: 'Morning', enabled: true, schedule: '0 8 * * *', mode: 'bot', bot: 'event', prompt: 'go', nextRunAt: 1000, createdBy: 'app', lastRun: { status: 'failed', at: 900, trigger: 'manual', note: 'a question is on screen' } },
            { id: 'c2', name: 'Tidy', enabled: false, schedule: '0 3 * * *', mode: 'bot', bot: 'event', task: 'tidy', prompt: '', nextRunAt: null, createdBy: 'app', stoppedReason: 'failed 10 times', lastRun: { status: 'weird', at: 1 } },
            { id: 'c3', name: 'Other bot', enabled: true, schedule: '0 8 * * *', mode: 'bot', bot: 'scout', prompt: 'x' },
            { id: 'c4', name: 'Session', enabled: true, schedule: '0 8 * * *', mode: 'new', prompt: 'x' },
            { id: 'bad id;', name: 'Bad', enabled: true, schedule: '0 8 * * *', mode: 'bot', bot: 'event' },
            null
        ]
        expect(parseRemoteBotCrons({ crons: jobs }, 'event')).toEqual([
            { id: 'c1', name: 'Morning', enabled: true, schedule: '0 8 * * *', prompt: 'go', nextRunAt: 1000, createdBy: 'app', lastRun: { status: 'failed', at: 900, trigger: 'manual', note: 'a question is on screen' } },
            { id: 'c2', name: 'Tidy', enabled: false, schedule: '0 3 * * *', task: 'tidy', prompt: '', nextRunAt: null, createdBy: 'app', stoppedReason: 'failed 10 times', lastRun: null }
        ])
        const many = Array.from({ length: REMOTE_BOT_CRONS_MAX + 3 }, (_, i) => ({ id: `c${i}`, name: 'n', enabled: true, schedule: '0 8 * * *', mode: 'bot', bot: 'event', prompt: '' }))
        expect(parseRemoteBotCrons({ crons: many }, 'event')).toHaveLength(REMOTE_BOT_CRONS_MAX)
        expect(parseRemoteBotCrons('nope', 'event')).toEqual([])

        expect(parseRemoteBotDetails({ details: { name: 'event', home: '/Users/x/bots/event', command: 'claude', commandFromConfig: false, soul: { text: 'hi', truncated: false }, memory: null } }, 'event'))
            .toEqual({ name: 'event', home: '/Users/x/bots/event', command: 'claude', commandFromConfig: false, soul: { text: 'hi', truncated: false }, memory: null })
        expect(parseRemoteBotDetails({ details: { name: 'other' } }, 'event')).toBeNull()
        expect(parseRemoteBotDetails({ details: { name: 'event', soul: { text: 'y'.repeat(BOT_TEXT_SHOWN_MAX + 5) } } }, 'event')?.soul).toEqual({ text: 'y'.repeat(BOT_TEXT_SHOWN_MAX), truncated: true })

        expect(parseRemoteBotMemory({ memory: { lines: 12, tidiedAt: 5, canUndo: true, changedSinceTidy: false, lastRefusal: { at: 9, code: 'person_line', message: 'm' } } }))
            .toEqual({ lines: 12, tidiedAt: 5, canUndo: true, changedSinceTidy: false, lastRefusal: { at: 9, code: 'person_line', message: 'm' } })
        expect(parseRemoteBotMemory({ memory: { lines: -3, canUndo: 'yes' } })).toEqual({ lines: 0, tidiedAt: null, canUndo: false, changedSinceTidy: false, lastRefusal: null })
        expect(parseRemoteBotMemory(null)).toBeNull()
    })

    test('details: one read of the bot and one of the jobs there; an older app falls back to the memory summary', async () => {
        const bot = { name: 'event', memory: { lines: 3, tidiedAt: null, canUndo: false, changedSinceTidy: false, lastRefusal: null } }
        const details = { name: 'event', home: '/h/event', command: 'claude', commandFromConfig: false, soul: { text: 's', truncated: false }, memory: { text: 'm', truncated: false } }
        const crons = { crons: [{ id: 'c1', name: 'Morning', enabled: true, schedule: '0 8 * * *', mode: 'bot', bot: 'event', prompt: 'go', nextRunAt: 1, createdBy: 'app', lastRun: null }], runs: [] }
        const { remote, calls } = remoteWith(async (_method, route) => (route === '/v1/crons' ? json(200, crons) : json(200, { bot, details })))
        const read = await remote.details('h-mini', 'event')
        expect(calls.sort()).toEqual(['macmini-june GET /v1/bots/event', 'macmini-june GET /v1/crons'])
        expect(read.memory?.lines).toBe(3)
        expect(read.details?.memory?.text).toBe('m')
        expect(read.crons?.map((cron) => cron.id)).toEqual(['c1'])
        expect(read.problems).toEqual({})
        expect(read.readAt).toBe(42)

        const older = remoteWith(async (_method, route) => {
            if (route === '/v1/bots/event/memory') return json(200, { memory: { lines: 7 } })
            return json(404, { error: { code: 'no_route', message: 'No route' } })
        })
        const old = await older.remote.details('h-mini', 'event')
        expect(old.details).toBeNull()
        expect(old.problems.details).toBe('Mac mini runs an older CLI Manager — update it to see this here.')
        expect(old.memory?.lines).toBe(7)
        expect(old.crons).toBeNull()

        const off = remoteWith(async () => json(200, {}), false)
        const none = await off.remote.details('h-mini', 'event')
        expect(off.calls).toEqual([])
        expect(none.problems.details).toContain('Control API is off')
        expect((await off.remote.details('h-gone', 'event')).problems.details).toContain('no longer on')
        expect((await off.remote.details('h-mini', '../x')).problems.details).toBe('Not a bot name.')
    })

    test('Wake… · Undo · a job\'s Run now / Pause / Resume go to that Mac; refusals come back in words', async () => {
        const { remote, calls } = remoteWith(async (_method, route) => {
            if (route.endsWith('/wake')) return json(409, { error: { code: 'awaiting_input', message: 'A question is on screen.' } })
            if (route.endsWith('/undo')) return json(200, { lines: 12 })
            if (route === '/v1/crons/c1/pause') return json(200, { cron: {} })
            if (route === '/v1/crons/c1/run') throw new RemoteApiError(504, 'remote_timeout', 'timed out')
            return json(500, {})
        })
        expect(await remote.wake('h-mini', 'event', '  look at the queue  ')).toEqual({ ok: false, message: 'Mac mini: A question is on screen.' })
        expect(await remote.undoTidy('h-mini', 'event')).toEqual({ ok: true, message: 'Undone on Mac mini — 12 lines.' })
        expect(await remote.cronAction('h-mini', 'c1', 'pause')).toEqual({ ok: true })
        const lost = await remote.cronAction('h-mini', 'c1', 'run')
        expect(lost.ok).toBe(false)
        expect(!lost.ok && lost.message).toContain('may or may not have happened')
        const failed = await remote.cronAction('h-mini', 'c1', 'resume')
        expect(!failed.ok && failed.message).toContain('HTTP 500')
        expect(calls).toEqual([
            'macmini-june POST /v1/bots/event/wake {"prompt":"look at the queue"}',
            'macmini-june POST /v1/bots/event/memory/undo',
            'macmini-june POST /v1/crons/c1/pause',
            'macmini-june POST /v1/crons/c1/run',
            'macmini-june POST /v1/crons/c1/resume'
        ])
        // nothing is sent for what is not a bot, a job or an action
        expect(await remote.wake('h-mini', 'event', '   ')).toEqual({ ok: false, message: 'Write a line of work first.' })
        expect(await remote.cronAction('h-mini', 'c1;rm', 'run')).toEqual({ ok: false, message: 'Not a job.' })
        expect(await remote.cronAction('h-mini', 'c1', 'delete')).toEqual({ ok: false, message: 'Not an action.' })
        expect(calls).toHaveLength(5)
    })
})
