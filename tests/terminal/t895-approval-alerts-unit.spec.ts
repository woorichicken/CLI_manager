import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { AgentStatusResolver } from '../../src/main/AgentStatusResolver'
import { appLog } from '../../src/main/appLog'
import { ApprovalAlerts, watchNotificationFailure, type ApprovalAlert } from '../../src/main/ApprovalAlerts'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { PhonePush } from '../../src/main/phone/PhonePush'
import { readPrompt, readTimedApproval } from '../../src/main/promptScreen'
import type { AgentEventKind } from '../../src/shared/types'

/**
 * T895 — approvals that block themselves (12-23, OPS X session): Claude Code 2.1.281+ asks before a dangerous `rm` in
 * bypass and auto mode, waits two minutes and denies it. The screens are recorded from 2.1.357 at 110 and 56 columns.
 */

const recorded = (columns: 110 | 56): string => fs.readFileSync(path.join(__dirname, 'fixtures/prompts', `claude-2.1.357-timed-rm-${columns}.txt`), 'utf8').replace(/\n$/, '')
const WIDE = recorded(110)
const at = (left: string, screen = WIDE): string => screen.replace(/in(\s+)\d+:\d\d/, `in$1${left}`)
const otherCommand = (screen: string): string => screen.replaceAll('$D/*', '$E/*')
const highlightNo = (screen: string): string => screen.replace('❯ 1. Yes', '  1. Yes').replace('  2. No', '❯ 2. No')
const WORKING = '✻ Working… (3s · esc to interrupt)\n'
const rows = (screen: string): string[] => screen.split('\n')

test('T895 a desktop notification logs one failure without its contents and nothing on success', () => {
    const events: unknown[] = []
    const log = appLog.event
    try {
        appLog.event = (event, fields) => events.push({ event, fields })
        const shown = new EventEmitter()
        watchNotificationFailure(shown, 'usage', () => {}, new Set())
        shown.emit('show')
        shown.emit('close')
        expect(events).toEqual([])

        for (const [message, error] of [
            ['(UNErrorDomain error 1.)', 'UNErrorDomain.1'],
            ['(UNErrorDomain erreur 1.)', 'UNErrorDomain.1'],
            ['(Error de UNErrorDomain 1.)', 'UNErrorDomain.1'],
            ['(UNErrorDomain 오류 1.)', 'UNErrorDomain.1'],
            ['（UNErrorDomainエラー1）', 'UNErrorDomain.1'],
            ['(UNErrorDomain-Fehler 1.)', 'UNErrorDomain.1'],
            ['（UNErrorDomain错误1。）', 'UNErrorDomain.1'],
            ['(Errore UNErrorDomain 1).', 'UNErrorDomain.1'],
            ['(UNErrorDomain, erro 1.)', 'UNErrorDomain.1'],
            ['(UNErrorDomain, ошибка 1)', 'UNErrorDomain.1'],
            ['(ข้อผิดพลาด UNErrorDomain 1)', 'UNErrorDomain.1'],
            ['（UNErrorDomain錯誤1 。）', 'UNErrorDomain.1'],
            ['(שגיאת UNErrorDomain - 1.)', 'UNErrorDomain.1'],
            ['(خطأ 1 في UNErrorDomain.)', 'UNErrorDomain.1'],
            ['(Virhe 1 kohteessa UNErrorDomain.)', 'UNErrorDomain.1'],
            ['(eroare 1 UNErrorDomain.)', 'UNErrorDomain.1'],
            ['(Помилка 1 у UNErrorDomain.)', 'UNErrorDomain.1'],
            ['/tmp/UNErrorDomain/4321/report.txt (UNErrorDomain error 1.)', 'UNErrorDomain.1'],
            ['/tmp/UNErrorDomain/4321/report.txt', 'other'],
            ['UNErrorDomain without a number', 'other']
        ]) {
            events.length = 0
            const failed = new EventEmitter()
            let released = 0
            watchNotificationFailure(failed, 'approval', () => { released++ }, new Set())
            failed.emit('failed', {}, `Private session /tmp/private/report.txt ${message}`)
            failed.emit('failed', {}, 'duplicate')
            expect(released).toBe(1)
            expect(events, message).toEqual([{ event: 'notification-failed', fields: { kind: 'approval', error } }])
        }
    } finally {
        appLog.event = log
    }
})

test('T895 a discarded notification stays pending until show, failure or close', () => {
    const pending = new Set<EventEmitter>()
    for (const event of ['failed', 'show', 'close']) {
        watchNotificationFailure(new EventEmitter(), 'cron', () => {}, pending)
        expect(pending.size, event).toBe(1)
        const [notification] = pending
        notification.emit(event, {}, 'UNErrorDomain error 1.')
        expect(pending.size, event).toBe(0)
    }
})

interface Shown extends ApprovalAlert { id: string; closed: boolean }

function setup(options: { seen?: () => boolean; silent?: boolean; mirror?: TerminalMirror } = {}) {
    let now = 1_000_000
    let hookWaits = false
    let enabled = true
    const screens = new Map<string, { text: string; at: number; exited?: boolean }>()
    const shown: Shown[] = []
    const phoned: string[] = []
    let reads = 0
    const alerts = new ApprovalAlerts({
        mirror: {
            ids: () => [...screens.keys()],
            hasExited: (id) => screens.get(id)?.exited === true,
            lastOutputAt: (id) => screens.get(id)?.at ?? 0,
            opencodePrompt: (id, session) => options.mirror?.opencodePrompt(id, session) ?? null,
            timedApproval: (id) => {
                reads++
                if (options.mirror) return options.mirror.timedApproval(id)
                return readTimedApproval(rows(screens.get(id)!.text))
            }
        },
        sessionName: () => '이벤트 팀장',
        hookWaits: () => hookWaits,
        isSeen: () => options.seen?.() ?? false,
        isSilentHere: () => options.silent ?? false,
        enabled: () => enabled,
        show: (id, alert) => {
            const entry: Shown = { ...alert, id, closed: false }
            shown.push(entry)
            return { close: () => { entry.closed = true } }
        },
        phone: (id) => phoned.push(id),
        now: () => now
    })
    const step = (text?: string, id = 's1'): void => {
        now += 1000
        if (text !== undefined) screens.set(id, { text, at: now - 1 })
        alerts.tick()
    }
    return {
        alerts, shown, phoned, screens, step,
        reads: () => reads,
        hook: (detail = 'Bash') => {
            hookWaits = true
            alerts.hookAsked('s1', detail)
        },
        setHookWaits: (value: boolean) => { hookWaits = value },
        setEnabled: (value: boolean) => { enabled = value },
        open: () => shown.filter((alert) => !alert.closed)
    }
}

test.describe('T895 reading the dialog', () => {
    test('the recorded dialogs, wide and wrapped', () => {
        expect(readTimedApproval(rows(WIDE))?.secondsLeft).toBe(119)
        expect(readTimedApproval(rows(recorded(56)))?.secondsLeft).toBe(111)
    })

    test('the countdown and the highlight are not the dialog; the command is', () => {
        for (const screen of [WIDE, recorded(56)]) {
            const key = readTimedApproval(rows(screen))?.key
            expect(readTimedApproval(rows(at('0:07', screen)))?.key).toBe(key)
            expect(readTimedApproval(rows(highlightNo(screen)))?.key).toBe(key)
            expect(readTimedApproval(rows(otherCommand(screen)))?.key).not.toBe(key)
        }
    })

    test('the same dialog in a pane made narrower is the same dialog', () => {
        const narrower = WIDE.replace(/╌+/g, '╌'.repeat(70)).replace(/─+/g, '─'.repeat(70))
            .replace('(empty variable can remove', '(empty\n │ variable can remove').replace('block this request', 'block\n this request')
            .replace(' · ctrl+x r to report unwanted prompt', '')
        expect(readTimedApproval(rows(narrower))).toEqual(readTimedApproval(rows(WIDE)))
    })

    test('an approval without a deadline, and the words quoted in an answer, are none', () => {
        const plain = fs.readFileSync(path.join(__dirname, 'fixtures/prompts/claude-2.1.351-permission-report-hint.txt'), 'utf8')
        expect(readTimedApproval(rows(plain))).toBeNull()
        const quoted = `⏺ ${WIDE.slice(WIDE.indexOf('Claude Code will'))}\n${'─'.repeat(60)}\n❯ \n${'─'.repeat(60)}\n  ? for shortcuts`
        expect(readTimedApproval(rows(quoted))).toBeNull()
    })

    test('the Chat card still answers a dialog whose countdown moved on, and no other', () => {
        const card = (text: string): string | undefined => readPrompt(rows(text), 'claude')?.signature
        expect(card(WIDE)).toBeTruthy()
        expect(card(at('0:07'))).toBe(card(WIDE))
        expect(card(highlightNo(WIDE))).not.toBe(card(WIDE))
        expect(card(otherCommand(WIDE))).not.toBe(card(WIDE))
        expect(card(WIDE.replace('$D/*\n╌', '$D/* # at 1:20\n╌'))).not.toBe(card(WIDE.replace('$D/*\n╌', '$D/* # at 1:30\n╌')))
    })
})

test.describe('T895 one alert for each dialog', () => {
    test('no hook: told at first sight with the time left, not again while it counts down', () => {
        const t = setup()
        t.step(at('1:59'))
        expect(t.shown).toHaveLength(1)
        expect(t.shown[0].title).toBe('이벤트 팀장 needs your approval')
        expect(t.shown[0].body).toContain('in 1:59')
        expect(t.shown[0].body).not.toMatch(/rm|\$D/)
        for (let left = 58; left > 40; left--) t.step(at(`1:${left}`))
        t.step(highlightNo(at('1:40')))
        expect(t.shown).toHaveLength(1)
        expect(t.phoned).toEqual(['s1'])
    })

    test('the next dialog is told: another command, or the same one with its time back', () => {
        const t = setup()
        t.step(at('1:20'))
        t.step(otherCommand(at('1:59')))
        expect(t.shown.map((alert) => alert.closed)).toEqual([true, false])
        t.step(otherCommand(at('1:58')))
        t.step(otherCommand(at('1:59').replace('1:59', '2:00')))
        expect(t.shown).toHaveLength(2)
        t.step(otherCommand(at('1:10')))
        t.step(otherCommand(at('1:59')))
        expect(t.shown.map((alert) => alert.closed)).toEqual([true, true, false])
    })

    test('answered or expired: taken back, after two blank reads', () => {
        const t = setup()
        t.step(at('1:59'))
        t.step(WORKING)
        expect(t.open()).toHaveLength(1)
        t.step(at('1:57'))
        t.step(WORKING)
        t.step()
        expect(t.open()).toHaveLength(0)
        expect(t.shown).toHaveLength(1)
    })

    test('the session closed or its program ended: taken back at once', () => {
        const t = setup()
        t.step(at('1:59'))
        t.alerts.forget('s1')
        expect(t.open()).toHaveLength(0)
        t.step(at('1:59'), 's2')
        t.screens.get('s2')!.exited = true
        t.step()
        t.step(at('1:59'), 's3')
        t.screens.delete('s3')
        t.step()
        expect(t.shown.filter((alert) => alert.id !== 's1' && !alert.closed)).toHaveLength(0)
    })

    test('silent while the person looks at it; told once when they leave it unanswered; taken back when they open it', () => {
        let seen = true
        const t = setup({ seen: () => seen })
        t.step(at('1:59'))
        t.step(at('1:58'))
        expect(t.shown).toHaveLength(0)
        seen = false
        t.step(at('1:30'))
        expect(t.shown).toHaveLength(1)
        expect(t.shown[0].body).toContain('in 1:30')
        seen = true
        t.step(at('1:20'))
        expect(t.open()).toHaveLength(0)
        seen = false
        t.step(at('1:10'))
        expect(t.shown).toHaveLength(1)
    })

    test('a session another Mac shows too: the banner without the sound', () => {
        const t = setup({ silent: true })
        t.step(at('1:59'))
        expect(t.shown[0].silent).toBe(true)
    })

    test('switched off: nothing is shown and nothing stays', () => {
        const t = setup()
        t.step(at('1:59'))
        t.setEnabled(false)
        t.step(at('1:58'))
        expect(t.open()).toHaveLength(0)
        t.step(otherCommand(at('1:59')))
        expect(t.shown).toHaveLength(1)
    })

    test('a screen that printed nothing is not read again', () => {
        const t = setup()
        t.step('$ ')
        t.step()
        const before = t.reads()
        for (let i = 0; i < 20; i++) t.step()
        expect(t.reads()).toBe(before)
    })
})

test('T895 OpenCode asks once on the Mac without exposing the question or duplicating the phone push', async () => {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
    let seen = true
    const t = setup({ mirror, seen: () => seen, silent: true })
    events.emit('created', 's1', 110, 36)
    const draw = async (name: string) => {
        const ansi = fs.readFileSync(path.join(__dirname, 'fixtures/opencode/2.5.1/panels', name + '.ansi'), 'utf8')
        events.emit('output', 's1', '\x1b[?1049l' + ansi)
        await mirror.flush('s1')
        t.step(name)
    }
    try {
        await draw('single')
        expect(t.shown).toHaveLength(0)
        seen = false
        t.step()
        await draw('second')
        await draw('editor')
        await draw('typed')
        expect(t.shown).toEqual([{
            id: 's1', title: '이벤트 팀장 needs you', body: 'OpenCode is waiting for your answer.', silent: true, closed: false
        }])
        expect(t.alerts.tells('s1')).toBe(false)
        await draw('answered')
        t.step()
        expect(t.open()).toHaveLength(0)
        await draw('tabs')
        await draw('shape')
        await draw('review')
        expect(t.shown).toHaveLength(2)
        seen = true
        t.step()
        expect(t.open()).toHaveLength(0)
        seen = false
        await draw('permission')
        await draw('reject')
        expect(t.shown).toHaveLength(3)
        expect(t.open()).toEqual([{
            id: 's1', title: '이벤트 팀장 needs your approval', body: 'OpenCode is waiting for permission.', silent: true, closed: false
        }])
        expect(t.alerts.tells('s1')).toBe(false)
        expect(t.phoned).toEqual([])
        t.setEnabled(false)
        t.step()
        expect(t.open()).toHaveLength(0)
    } finally {
        t.alerts.stop()
        mirror.disposeAll()
    }
})

test.describe('T895 hook and screen together', () => {
    test('hook first, then its dialog on screen: one alert, with the time left', () => {
        const t = setup()
        t.hook()
        t.step(at('1:59'))
        for (let left = 58; left > 50; left--) t.step(at(`1:${left}`))
        expect(t.shown.map((alert) => alert.title)).toEqual(['이벤트 팀장 needs your approval'])
    })

    test('the dialog drawn late, after the hook was told: still one', () => {
        const t = setup()
        t.hook()
        t.step(WORKING)
        t.step(WORKING)
        expect(t.shown).toHaveLength(1)
        t.step(at('1:59'))
        t.step(at('1:58'))
        expect(t.shown).toHaveLength(1)
        t.step(WORKING)
        t.step()
        expect(t.open()).toHaveLength(0)
    })

    test('a hook with no deadline on screen is told as before, and taken back when answered', () => {
        const t = setup()
        t.hook()
        t.step(WORKING)
        t.step(WORKING)
        expect(t.shown.map((alert) => alert.body)).toEqual(['Waiting for approval: Bash'])
        t.setHookWaits(false)
        t.step()
        expect(t.open()).toHaveLength(0)
    })

    test('a request queued behind an open dialog is told once that one is gone', () => {
        const t = setup()
        t.step(at('1:59'))
        for (let left = 58; left > 48; left--) t.step(at(`1:${left}`))
        t.hook('Write')
        t.step(at('1:47'))
        expect(t.shown).toHaveLength(1)
        t.step('Write\n')
        t.step()
        t.step()
        expect(t.open().map((alert) => alert.body)).toEqual(['Waiting for approval: Write'])
    })
})

test.describe('T895 the hook status', () => {
    const asksOf = (kinds: AgentEventKind[]): string[] => {
        const resolver = new AgentStatusResolver(() => [{ terminalId: 't1', cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude' }])
        const asks: string[] = []
        kinds.forEach((kind, index) => {
            const listener = (): void => { asks.push(`${index}:${kind}`) }
            resolver.on('ask', listener)
            resolver.applyEvent({ tool: 'claude', kind, cliSessionId: 'c1', at: Date.now() })
            resolver.removeAllListeners('ask')
        })
        return asks
    }

    test('every permission request of a turn asks; the notification that follows one does not', () => {
        expect(asksOf(['turn-start', 'permission', 'notification', 'permission', 'permission', 'turn-end', 'turn-start', 'permission']))
            .toEqual(['1:permission', '3:permission', '4:permission', '7:permission'])
    })

    test('a nudge while nothing was waiting still asks', () => {
        expect(asksOf(['turn-start', 'turn-end', 'notification', 'notification'])).toEqual(['2:notification'])
    })
})

test.describe('T895 the phone', () => {
    const dirs: string[] = []
    test.afterEach(() => {
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    function push(countdown: () => boolean) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't895-'))
        dirs.push(dir)
        const log = path.join(dir, 'push.log')
        process.env.CLIMANGER_TEST_USERDATA = dir
        process.env.CLIMANAGER_PHONE_PUSH_LOG = log
        let inUse = false
        const phone = new PhonePush({
            keysFile: path.join(dir, 'vapid.json'),
            subscriptionsFile: path.join(dir, 'push.json'),
            macInUse: () => inUse,
            session: () => ({ name: 'OPS X', agent: true }),
            hasCountdown: countdown,
            now: () => 1_000_000
        })
        expect(phone.subscribe({ endpoint: 'https://push.example/t895', keys: { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') } }, 'device:1')).toBe(true)
        const titles = (): string[] => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line).payload.title) : []
        return { phone, titles, setInUse: (value: boolean) => { inUse = value } }
    }

    test.afterAll(() => {
        delete process.env.CLIMANGER_TEST_USERDATA
        delete process.env.CLIMANAGER_PHONE_PUSH_LOG
    })

    test('each timed approval reaches it, two within a minute too, once each; none while the Mac is in use', () => {
        const t = push(() => true)
        t.phone.onStatus([{ sessionId: 's1', state: 'waiting', question: 'Do you want to proceed?' }])
        expect(t.titles()).toEqual([])
        t.phone.approvalWaits('s1', { title: 'first', body: '' })
        t.phone.approvalWaits('s1', { title: 'second', body: '' })
        expect(t.titles()).toEqual(['first', 'second'])
        t.setInUse(true)
        t.phone.approvalWaits('s1', { title: 'third', body: '' })
        expect(t.titles()).toHaveLength(2)
    })

    test('alerts switched off: the phone\'s own question alert comes back', () => {
        const alerts = setup()
        alerts.step(at('1:59'))
        const t = push(() => alerts.alerts.tells('s1'))
        t.phone.onStatus([{ sessionId: 's1', state: 'waiting', question: 'Do you want to proceed?' }])
        expect(t.titles()).toEqual([])
        t.phone.forgetSession('s1')
        alerts.setEnabled(false)
        t.phone.onStatus([{ sessionId: 's1', state: 'waiting', question: 'Do you want to proceed?' }])
        expect(t.titles()).toEqual(['OPS X needs you'])
    })

    test('a question without a deadline goes as before', () => {
        const t = push(() => false)
        t.phone.onStatus([{ sessionId: 's1', state: 'waiting', question: 'Which one?' }])
        expect(t.titles()).toEqual(['OPS X needs you'])
    })
})

test('T895 what a second of watching costs with 46 terminals, 10 of them printing', async () => {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 110, rows: 40 }), hasTerminal: () => true } as never)
    const ids = Array.from({ length: 46 }, (_, index) => `s${index}`)
    for (const id of ids) {
        events.emit('created', id, 110, 40)
        events.emit('output', id, WIDE.replace(/automatically[^\n]*/, 'nothing').replace(/\n/g, '\r\n'))
    }
    await Promise.all(ids.map((id) => mirror.flush(id)))
    let now = Date.now() + 10_000
    const printing = new Set(ids.slice(0, 10))
    const alerts = new ApprovalAlerts({
        mirror: { ids: () => ids, hasExited: () => false, lastOutputAt: (id) => (printing.has(id) ? now : 0), timedApproval: (id) => mirror.timedApproval(id), opencodePrompt: (id, session) => mirror.opencodePrompt(id, session) },
        sessionName: () => null, hookWaits: () => false, isSeen: () => false, isSilentHere: () => false, enabled: () => true,
        show: () => ({ close: () => undefined }), phone: () => undefined, now: () => now
    })
    const times: number[] = []
    for (let i = 0; i < 60; i++) {
        now += 1000
        const started = performance.now()
        alerts.tick()
        times.push(performance.now() - started)
    }
    const median = times.slice(5).sort((a, b) => a - b)[27]
    console.log(`T895 tick median ${median.toFixed(3)} ms`)
    expect(median).toBeLessThan(5)
    mirror.disposeAll()
})
