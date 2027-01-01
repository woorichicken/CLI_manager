import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { describeSchedule } from '../../src/shared/cron'
import { BOT_TEXT_SHOWN_MAX, isHiddenBotEntry } from '../../src/shared/bots'
import { RemoteBots, parseRemoteBotCrons, parseRemoteBotDetails, parseRemoteBotMemory, parseRemoteBotWebhooks, REMOTE_BOT_CRONS_MAX, REMOTE_BOT_WEBHOOKS_MAX } from '../../src/main/RemoteBots'
import { readBotDetails } from '../../src/main/botHomes'
import { applySettingsPatch } from '../../src/main/settingsApi'
import { RemoteApiError } from '../../src/main/RemoteControlApi'
import type { HostSessionsHost } from '../../src/main/HostSessions'
import type { UserSettings } from '../../src/shared/types'
import { maskSecretLines } from '../../src/main/maskSecrets'

/**
 * T790 — the bot screen (app tab `app:bots`, decision 0027 2026-12-22), Electron-less: a schedule in words, a bot's
 * home read for the screen (masked, cut, links refused), another Mac's details / jobs / memory read and checked again
 * here, Wake… · Undo · a job's Run now / Pause / Resume sent there, and `hiddenBots` taking `<host id>/<name>` for a
 * bot on another Mac.
 *
 * Review (12-22, the lead): what the bot screen sends to another Mac is masked first — Korean names, `name is value`,
 * a name with a space and markdown, Telegram · Vercel · Cloudflare tokens, Slack webhook URLs — and masked before it is
 * cut, so a token cut at the end shows no piece of it; a row's menu reads the memory summary only.
 *
 * Fails on the code before this change: describeSchedule, readBotDetails, isHiddenBotEntry and RemoteBots.details …
 * do not exist, and the Settings API refuses `h-mini/event` in `hiddenBots`. The review's three tests fail on 59f98568.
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
            { id: 'c1', name: 'Morning', enabled: true, schedule: '0 8 * * *', mode: 'bot', prompt: 'go', about: 'go', nextRunAt: 1000, createdBy: 'app', lastRun: { status: 'failed', at: 900, trigger: 'manual', note: 'a question is on screen' } },
            { id: 'c2', name: 'Tidy', enabled: false, schedule: '0 3 * * *', mode: 'bot', task: 'tidy', prompt: '', about: "Tidies the bot's memory", nextRunAt: null, createdBy: 'app', stoppedReason: 'failed 10 times', lastRun: null }
        ])
        const many = Array.from({ length: REMOTE_BOT_CRONS_MAX + 3 }, (_, i) => ({ id: `c${i}`, name: 'n', enabled: true, schedule: '0 8 * * *', mode: 'bot', bot: 'event', prompt: '' }))
        expect(parseRemoteBotCrons({ crons: many }, 'event')).toHaveLength(REMOTE_BOT_CRONS_MAX)
        expect(parseRemoteBotCrons('nope', 'event')).toEqual([])

        expect(parseRemoteBotDetails({ details: { name: 'event', home: '/Users/x/bots/event', command: 'claude', commandFromConfig: false, soul: { text: 'hi', truncated: false }, memory: null } }, 'event'))
            .toEqual({ name: 'event', home: '/Users/x/bots/event', command: 'claude', commandFromConfig: false, soul: { text: 'hi', truncated: false }, memory: null })
        expect(parseRemoteBotDetails({ details: { name: 'other' } }, 'event')).toBeNull()
        expect(parseRemoteBotDetails({ details: { name: 'event', soul: { text: 'y'.repeat(BOT_TEXT_SHOWN_MAX + 5) } } }, 'event')?.soul).toEqual({ text: 'y'.repeat(BOT_TEXT_SHOWN_MAX), truncated: true, fixed: 'too_long' })

        expect(parseRemoteBotMemory({ memory: { lines: 12, tidiedAt: 5, canUndo: true, changedSinceTidy: false, lastRefusal: { at: 9, code: 'person_line', message: 'm' } } }))
            .toEqual({ lines: 12, tidiedAt: 5, canUndo: true, changedSinceTidy: false, lastRefusal: { at: 9, code: 'person_line', message: 'm' } })
        expect(parseRemoteBotMemory({ memory: { lines: -3, canUndo: 'yes' } })).toEqual({ lines: 0, tidiedAt: null, canUndo: false, changedSinceTidy: false, lastRefusal: null })
        expect(parseRemoteBotMemory(null)).toBeNull()
    })

    test('details: one read of the bot, one of its jobs and one of its webhooks there; an older app falls back to the memory summary', async () => {
        const bot = { name: 'event', memory: { lines: 3, tidiedAt: null, canUndo: false, changedSinceTidy: false, lastRefusal: null } }
        const details = { name: 'event', home: '/h/event', command: 'claude', commandFromConfig: false, soul: { text: 's', truncated: false }, memory: { text: 'm', truncated: false } }
        const hook = { id: 'a'.repeat(32), name: 'Release notes', bot: 'event', auth: 'github' as const, maxBytes: 262144, perMinute: 10 }
        const crons = { crons: [{ id: 'c1', name: 'Morning', enabled: true, schedule: '0 8 * * *', mode: 'bot', bot: 'event', prompt: 'go', nextRunAt: 1, createdBy: 'app', lastRun: null }], runs: [] }
        const { remote, calls } = remoteWith(async (_method, route) => (route === '/v1/crons' ? json(200, crons) : route.endsWith('/webhooks') ? json(200, { enabled: true, listening: true, hooks: [hook] }) : json(200, { bot, details })))
        const read = await remote.details('h-mini', 'event')
        expect(calls.sort()).toEqual(['macmini-june GET /v1/bots/event', 'macmini-june GET /v1/bots/event/webhooks', 'macmini-june GET /v1/crons'])
        expect(read.memory?.lines).toBe(3)
        expect(read.details?.memory?.text).toBe('m')
        expect(read.crons?.map((cron) => cron.id)).toEqual(['c1'])
        expect(read.webhooks).toEqual({ enabled: true, listening: true, hooks: [hook] })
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
        expect(old.webhooks).toBeNull()

        const partly = remoteWith(async (_method, route) => (route.endsWith('/webhooks') ? json(404, { error: { code: 'no_route', message: 'No route' } }) : route === '/v1/crons' ? json(200, crons) : json(200, { bot, details })))
        const some = await partly.remote.details('h-mini', 'event')
        expect(some.details?.memory?.text, 'an app with the bot screen but no webhooks yet').toBe('m')
        expect(some.problems).toEqual({ webhooks: 'Mac mini runs an older CLI Manager — update it to see this here.' })

        const off = remoteWith(async () => json(200, {}), false)
        const none = await off.remote.details('h-mini', 'event')
        expect(off.calls).toEqual([])
        expect(none.problems.details).toContain('Control API is off')
        expect((await off.remote.details('h-gone', 'event')).problems.details).toContain('no longer on')
        expect((await off.remote.details('h-mini', '../x')).problems.details).toBe('Not a bot name.')
    })

    test('another Mac\'s webhooks: that bot\'s only, public fields only, each checked again', () => {
        const id = (n: number): string => n.toString(16).padStart(32, '0')
        const good = { id: id(1), name: '배포 알림', bot: 'event', auth: 'header', maxBytes: 262144, perMinute: 10 }
        expect(parseRemoteBotWebhooks({
            enabled: true, listening: false, error: 'Port 47823 is in use.', port: 47823, bots: ['event'],
            hooks: [
                { ...good, secret: 'never shown', home: '/Users/x/bots/event' },
                { ...good, id: id(2), unavailable: true },
                { ...good, id: id(2), name: 'Twice' },
                { ...good, id: id(6), maxBytes: 'big' },
                { ...good, id: id(7), perMinute: -1 },
                { ...good, id: id(3), bot: 'other' },
                { ...good, id: '../x' },
                { ...good, id: id(4), name: '<b>x</b>' },
                { ...good, id: id(5), auth: 'none' },
                null
            ]
        }, 'event')).toEqual({ enabled: true, listening: false, error: 'Port 47823 is in use.', hooks: [good, { ...good, id: id(2), unavailable: true }] })
        const many = Array.from({ length: REMOTE_BOT_WEBHOOKS_MAX + 3 }, (_, n) => ({ ...good, id: id(n) }))
        expect(parseRemoteBotWebhooks({ hooks: many }, 'event')?.hooks).toHaveLength(REMOTE_BOT_WEBHOOKS_MAX)
        expect(parseRemoteBotWebhooks({ hooks: 'nope' }, 'event')).toBeNull()
    })

    test('Wake… · Undo · a job\'s Run now / Pause / Resume go to that Mac; refusals come back in words', async () => {
        const { remote, calls } = remoteWith(async (_method, route) => {
            if (route.endsWith('/wake')) return json(409, { error: { code: 'awaiting_input', message: 'A question is on screen.' } })
            if (route.endsWith('/undo')) return json(200, { lines: 12 })
            if (route === '/v1/crons/c1/pause') return json(200, { cron: {} })
            if (route === '/v1/crons/c1/run') throw new RemoteApiError(504, 'remote_timeout', 'timed out', undefined, true)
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
            'macmini-june POST /v1/bots/event/wake {"prompt":"look at the queue","byPerson":true}',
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

    test('review ①: secrets the bot screen could send are masked — each case', () => {
        const piece = (...parts: string[]): string => parts.join('')
        const cases: Array<[string, string]> = [
            [`SFTP 비번: ${piece('Abcd', '1234', '!xy')}`, piece('Abcd', '1234', '!xy')],
            [`비밀번호는 ${piece('hunter', '2222', 'zz')}`, piece('hunter', '2222', 'zz')],
            [`서버 암호 = ${piece('Qw3r', 'ty99', 'Zx')}`, piece('Qw3r', 'ty99', 'Zx')],
            [`**API key**: ${piece('abcdEFGH', '12345678')}`, piece('abcdEFGH', '12345678')],
            [`- access key: ${piece('ZYXW', 'vuts', '9876')}`, piece('ZYXW', 'vuts', '9876')],
            [`the password is ${piece('hunter', '2222', 'qq')}`, piece('hunter', '2222', 'qq')],
            [`bot ${piece('123456789', ':', 'AAH4Qp9xZk3vYb7LmN2oPq8RsT5uVw1XyZa')}`, piece('AAH4Qp9xZk3vYb7LmN2oPq8RsT5uVw1XyZa')],
            [`token ${piece('vcp', '_', 'Ab12Cd34Ef56Gh78Ij90Kl12')}`, piece('Ab12Cd34Ef56Gh78Ij90Kl12')],
            [`cf ${piece('Xy9_Ab12-Cd34Ef56Gh', '78Ij90Kl12Mn34Op56QrS')}`, piece('Xy9_Ab12-Cd34Ef56Gh', '78Ij90Kl12Mn34Op56QrS')],
            [`hook ${piece('https://hooks.slack.com/services/', 'T0000ABCD/B0000EFGH/', 'xyzXYZ0123456789abcdABCD')}`, piece('B0000EFGH/', 'xyzXYZ0123456789abcdABCD')]
        ]
        for (const [line, secret] of cases) {
            const masked = maskSecretLines([line], { joinLines: false }).lines[0]
            expect(masked, line.split(':')[0]).not.toContain(secret)
            expect(masked, line).toContain('[REDACTED]')
        }
        // left alone: a git commit id, a word after a name with no value form, a plain sentence
        const sha = 'a'.repeat(20) + '0123456789abcdef0123'
        for (const plain of [`commit ${sha}`, 'the token works now', '비밀번호를 바꿨다']) {
            expect(maskSecretLines([plain], { joinLines: false }).lines[0], plain).toBe(plain)
        }
    })

    test('review ②: masked before it is cut — a token across the cut shows no piece', () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t790-cut-')))
        try {
            const home = path.join(root, 'scout')
            fs.mkdirSync(home)
            const token = ['ghp', 'Q7w8E9r0T1y2U3i4O5p6A7s8D9f0G1h2J3k4'].join('_')
            fs.writeFileSync(path.join(home, 'SOUL.md'), 'soul\n')
            // the cut falls 15 characters into the token: «ghp_Q7w8E9r0T1y» alone matches no pattern
            fs.writeFileSync(path.join(home, 'MEMORY.md'), `${'m'.repeat(BOT_TEXT_SHOWN_MAX - 16)} ${token} tail\n`)
            const shown = readBotDetails(root, 'scout').memory
            expect(shown?.truncated).toBe(true)
            expect(shown?.text.length).toBeLessThanOrEqual(BOT_TEXT_SHOWN_MAX)
            expect(shown?.text).not.toContain(token.slice(0, 10))
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })

    test('review ④: a row menu\'s memory line is one read of the summary — no SOUL or MEMORY text', async () => {
        const { remote, calls } = remoteWith(async (_method, route) => json(200, route.endsWith('/memory') ? { memory: { lines: 4, canUndo: true } } : {}))
        const read = await remote.memory('h-mini', 'event')
        expect(calls).toEqual(['macmini-june GET /v1/bots/event/memory'])
        expect(read).toEqual({ memory: { lines: 4, tidiedAt: null, canUndo: true, changedSinceTidy: false, lastRefusal: null }, problem: null })
        const failing = remoteWith(async () => json(404, { error: { code: 'bot_not_found', message: 'No bot "event".' } }))
        expect(await failing.remote.memory('h-mini', 'event')).toEqual({ memory: null, problem: 'Mac mini: No bot "event".' })
        const off = remoteWith(async () => json(200, {}), false)
        expect((await off.remote.memory('h-mini', 'event')).problem).toContain('Control API is off')
        expect(off.calls).toEqual([])
    })
})
