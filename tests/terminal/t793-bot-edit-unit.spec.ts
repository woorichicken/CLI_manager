import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { BOT_TEXT_SHOWN_MAX, keepsLockedLines } from '../../src/shared/bots'
import { readBotDetails } from '../../src/main/botHomes'
import { saveBotCommand, saveBotText } from '../../src/main/botEdit'
import { botMemoryView, tidyBotMemory, undoBotMemoryTidy } from '../../src/main/botMemory'
import { saveBotProfile } from '../../src/main/botProfile'
import { ControlApiError, ControlApiService } from '../../src/main/ControlApiService'
import { BotService } from '../../src/main/BotService'
import { RemoteBots } from '../../src/main/RemoteBots'
import { climCronNew, cronApiBody, cronForAgent, cronMissing } from '../../src/renderer/src/utils/cronForAgent'
import { remoteBotConnection } from '../../src/renderer/src/hooks/useRemoteBotConnection'

/**
 * T793 — MEMORY.md, SOUL.md and bot.json's command edited on the bot screen (decision 0027, 2026-12-22 round 2: the
 * person, 「여기서 md 파일을 보고 수정할수 있는지」), Electron-less over real folders: a save on the version read, another
 * version refused and left alone, hidden lines kept as the file has them and refused when touched, links and other names
 * refused, line ends and mode kept, Undo off after an edit; the same through another Mac's API; and the new-job form's
 * `clim cron new` line read back by a shell.
 *
 * Fails on the code before this change: there is no save, no revision and no such line.
 */

const secret = ['sk', 'ant', 'Q7w8E9r0T1y2U3i4O5p6'].join('-')
const other = ['sk', 'ant', 'Zz9Yy8Xx7Ww6Vv5Uu4Tt'].join('-')

function code(run: () => unknown): string {
    try {
        run()
    } catch (error) {
        return error instanceof ControlApiError ? error.code : `threw ${String(error)}`
    }
    return 'ok'
}

test.describe('T793 bot edits (unit)', () => {
    let root = ''
    let home = ''
    const at = (file: string): string => path.join(home, file)
    const read = (file = 'MEMORY.md'): string => fs.readFileSync(at(file), 'utf-8')
    const shown = () => readBotDetails(root, 'scout')

    test.beforeEach(() => {
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t793-')))
        home = path.join(root, 'scout')
        fs.mkdirSync(home)
        fs.writeFileSync(at('SOUL.md'), '# scout\n')
        fs.writeFileSync(at('MEMORY.md'), '- one\n- two\n')
    })
    test.afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

    test('a save on the version read replaces the file, its mode kept; the same revision again is refused', () => {
        fs.chmodSync(at('MEMORY.md'), 0o640)
        const revision = shown().memory!.revision!
        saveBotText(home, 'memory', { text: '- one\n- 2\n- three', revision })
        expect(read()).toBe('- one\n- 2\n- three')
        expect(fs.statSync(at('MEMORY.md')).mode & 0o777).toBe(0o640)
        expect(code(() => saveBotText(home, 'memory', { text: 'late', revision }))).toBe('bot_file_changed')
        expect(read()).toBe('- one\n- 2\n- three')
        saveBotText(home, 'soul', { text: '# scout\nI watch.\n', revision: shown().soul!.revision! })
        expect(read('SOUL.md')).toBe('# scout\nI watch.\n')
        expect(fs.readdirSync(home).filter((name) => name.endsWith('.tmp'))).toEqual([])
    })

    test('a file that changed — before the save, or in the moment of it — is never written over', () => {
        const revision = shown().memory!.revision!
        fs.appendFileSync(at('MEMORY.md'), '- the bot added this\n')
        expect(code(() => saveBotText(home, 'memory', { text: 'mine', revision }))).toBe('bot_file_changed')
        const now = shown().memory!.revision!
        expect(code(() => saveBotText(home, 'memory', { text: 'mine', revision: now }, { beforeWrite: () => fs.appendFileSync(at('MEMORY.md'), '- and this\n') }))).toBe('bot_file_changed')
        expect(read()).toBe('- one\n- two\n- the bot added this\n- and this\n')
        fs.rmSync(at('MEMORY.md'))
        expect(code(() => saveBotText(home, 'memory', { text: 'mine', revision: now }))).toBe('bot_file_changed')
        expect(fs.existsSync(at('MEMORY.md'))).toBe(false)
    })

    test('hidden lines: kept as the file has them, moved with their block, refused when touched, removed or doubled', () => {
        const raw = `## A\ntoken: ${secret}\n## B\ntoken: ${other}\npath ${os.homedir()}/x\nliteral [REDACTED]\n`
        fs.writeFileSync(at('MEMORY.md'), raw)
        const file = shown().memory!
        expect(file.text).not.toContain(secret)
        expect(file.text).not.toContain(other)
        const lines = file.text.split('\n')
        expect(lines[1]).toMatch(/^token: \[REDACTED [0-9a-f]{8}\]$/)
        expect(lines[1]).not.toBe(lines[3])
        // an edit elsewhere: both secrets, the home path and the literal mask are the file's own again
        saveBotText(home, 'memory', { text: file.text.replace('## A', '## A, renamed'), revision: file.revision! })
        expect(read()).toBe(raw.replace('## A', '## A, renamed'))
        // the two sections swapped: each secret goes with its own heading
        const again = shown().memory!
        const l = again.text.split('\n')
        saveBotText(home, 'memory', { text: [l[2], l[3], l[0], l[1], ...l.slice(4)].join('\n'), revision: again.revision! })
        expect(read()).toBe(`## B\ntoken: ${other}\n## A, renamed\ntoken: ${secret}\npath ${os.homedir()}/x\nliteral [REDACTED]\n`)
        const kept = read()
        const last = shown().memory!
        const hidden = last.text.split('\n')[1]
        for (const text of [
            last.text.replace(hidden, `${hidden} x`),
            last.text.replace(`${hidden}\n`, ''),
            last.text.replace(hidden, `${hidden}\n${hidden}`),
            last.text.replace(hidden, 'token: [REDACTED]'),
            `${last.text}\nkey: [REDACTED 00000000]`
        ]) {
            expect(code(() => saveBotText(home, 'memory', { text, revision: last.revision! })), text).toBe('hidden_text')
            expect(read()).toBe(kept)
        }
        expect(keepsLockedLines(last.text, last.text.replace(hidden, `${hidden} x`))).toBe(false)
        expect(keepsLockedLines(last.text, `- new\n${last.text}`)).toBe(true)
    })

    test('a private key block goes back whole', () => {
        const key = ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' ')
        const end = ['-----END OPENSSH', 'PRIVATE KEY-----'].join(' ')
        const raw = `notes\n${key}\nabcd1234\nefgh5678\n${end}\n`
        fs.writeFileSync(at('MEMORY.md'), raw)
        const file = shown().memory!
        expect(file.text).not.toContain('abcd1234')
        saveBotText(home, 'memory', { text: `${file.text}more\n`, revision: file.revision! })
        expect(read()).toBe(`${raw}more\n`)
    })

    test('links, other names and wrong bodies are refused; nothing outside the home is read or written', async () => {
        const outside = path.join(root, 'outside.md')
        fs.writeFileSync(outside, 'outside\n')
        const revision = shown().memory!.revision!
        fs.rmSync(at('MEMORY.md'))
        fs.symlinkSync(outside, at('MEMORY.md'))
        expect(shown().memory).toBeNull()
        expect(code(() => saveBotText(home, 'memory', { text: 'x', revision }))).toBe('not_plain')
        expect(fs.readFileSync(outside, 'utf-8')).toBe('outside\n')
        expect(code(() => saveBotText(home, 'soul', { text: 'x', revision: undefined }))).toBe('bad_request')
        expect(code(() => saveBotText(home, 'soul', { text: 7, revision }))).toBe('bad_request')
        expect(code(() => saveBotText(home, 'soul', { text: 'x'.repeat(BOT_TEXT_SHOWN_MAX + 1), revision }))).toBe('too_long')

        const bots = new BotService({ root: () => root, sessions: () => [], itemCounts: () => ({ open: 0, needsYou: 0 }) } as never)
        const refused = async (run: Promise<unknown>): Promise<string> => run.then(() => 'ok', (error) => (error as ControlApiError).code ?? String(error))
        const soul = shown().soul!.revision!
        for (const file of ['../outside', '../../outside.md', 'SOUL.md', 'MEMORY.md', 'constructor', '__proto__', '']) {
            expect(await refused(bots.saveText('scout', file, { text: 'x', revision: soul })), file).toBe('unknown_file')
        }
        for (const name of ['../scout', '..', 'scout/..', '/etc', 'Scout']) {
            expect(await refused(bots.saveText(name, 'soul', { text: 'x', revision: soul })), name).toBe('bad_name')
        }
        fs.symlinkSync(home, path.join(root, 'linked'))
        expect(await refused(bots.saveText('linked', 'soul', { text: 'x', revision: soul }))).toBe('bot_not_found')
        expect(read('SOUL.md')).toBe('# scout\n')
        expect(fs.readFileSync(outside, 'utf-8')).toBe('outside\n')
        expect((await bots.saveText('scout', 'soul', { text: 'now\n', revision: soul })).soul!.text).toBe('now\n')
    })

    test('what a text box cannot give back byte for byte is read only: too long, not UTF-8, mixed line ends; CRLF is kept', () => {
        fs.writeFileSync(at('MEMORY.md'), 'a\r\nb\r\n')
        const crlf = shown().memory!
        expect(crlf.text).toBe('a\nb\n')
        saveBotText(home, 'memory', { text: 'a\nb\nc\n', revision: crlf.revision! })
        expect(read()).toBe('a\r\nb\r\nc\r\n')
        const cases: Array<[Buffer, string]> = [
            [Buffer.from('a\r\nb\n'), 'line_ends'],
            [Buffer.from('a\rb'), 'line_ends'],
            [Buffer.from([0x61, 0xff, 0xfe]), 'not_text'],
            [Buffer.from('m'.repeat(BOT_TEXT_SHOWN_MAX + 1)), 'too_long']
        ]
        for (const [body, fixed] of cases) {
            fs.writeFileSync(at('MEMORY.md'), body)
            const file = shown().memory!
            expect(file.fixed).toBe(fixed)
            expect(file.revision).toBeUndefined()
        }
    })

    test('an edit after a tidy-up turns Undo off by the rule there was', () => {
        fs.writeFileSync(at('MEMORY.md'), Array.from({ length: 10 }, (_, i) => `- 2026-12-${String(i + 10)} note ${i}`).join('\n') + '\n')
        const lines = read().trim().split('\n')
        tidyBotMemory(home, { draft: { keep: lines.slice(1), merge: [], retire: [lines[0]], add: [] } })
        expect(botMemoryView(home).canUndo).toBe(true)
        const file = shown().memory!
        saveBotText(home, 'memory', { text: `${file.text}- mine\n`, revision: file.revision! })
        expect(botMemoryView(home)).toMatchObject({ canUndo: false, changedSinceTidy: true })
        expect(code(() => undoBotMemoryTidy(home))).toBe('memory_changed')
        expect(read()).toContain('- mine')
    })

    test("bot.json's command: other keys kept, empty puts back the default, a shell line · a secret · a broken file refused", () => {
        saveBotCommand(home, { command: 'claude --model haiku', revision: shown().commandRevision! })
        expect(shown()).toMatchObject({ command: 'claude --model haiku', commandFromConfig: true })
        fs.writeFileSync(at('bot.json'), JSON.stringify({ command: 'claude', note: 'keep' }))
        const revision = shown().commandRevision!
        for (const command of ['claude; rm -rf x', 'KEY=1 claude', 'claude `id`', 'claude "x"']) {
            expect(code(() => saveBotCommand(home, { command, revision })), command).toBe('bad_request')
        }
        saveBotCommand(home, { command: 'codex', revision })
        expect(JSON.parse(read('bot.json'))).toEqual({ command: 'codex', note: 'keep' })
        expect(code(() => saveBotCommand(home, { command: 'claude', revision }))).toBe('bot_file_changed')
        saveBotCommand(home, { command: '', revision: shown().commandRevision! })
        expect(JSON.parse(read('bot.json'))).toEqual({ note: 'keep' })
        expect(shown()).toMatchObject({ command: 'claude', commandFromConfig: false })
        fs.writeFileSync(at('bot.json'), JSON.stringify({ command: `claude --api-key ${secret}` }))
        expect(shown().command).not.toContain(secret)
        expect(shown()).toMatchObject({ commandFixed: 'hidden' })
        expect(code(() => saveBotCommand(home, { command: 'claude', revision }))).toBe('hidden_text')
        fs.writeFileSync(at('bot.json'), '{ not json')
        expect(shown()).toMatchObject({ commandFixed: 'bad_config' })
        expect(code(() => saveBotCommand(home, { command: 'claude', revision }))).toBe('not_editable')
        expect(read('bot.json')).toBe('{ not json')
    })

    test('bot.json with characters that are not UTF-8 in another key: its command and its shown name are not saved over them', () => {
        const kept = Buffer.concat([Buffer.from('{"command":"claude","note":"'), Buffer.from([0xb0, 0xa1]), Buffer.from('"}')])
        fs.writeFileSync(at('bot.json'), kept)
        const { commandRevision, commandFixed, command } = shown()
        expect(code(() => saveBotCommand(home, { command: 'codex', revision: commandRevision ?? 'none' }))).toBe('not_editable')
        expect(code(() => saveBotProfile(home, { displayName: 'Scout' }, () => null))).toBe('not_editable')
        expect(fs.readFileSync(at('bot.json')).equals(kept)).toBe(true)
        expect({ commandFixed, command }, 'it still says what a wake starts').toEqual({ commandFixed: 'bad_config', command: 'claude' })
    })

    test("another Mac's bot is saved through that Mac's routes; an older app, a change there and this Mac's API off are said", async () => {
        const calls: string[] = []
        let answer: { status: number; body: unknown } = { status: 200, body: {} }
        let apiOn = true
        const remote = new RemoteBots({
            hosts: () => [{ target: 'macmini-june', hostId: 'h-mini', name: 'Mac mini' }],
            call: async (_host, request) => {
                calls.push(`${request.method} ${request.path} ${JSON.stringify(request.body)}`)
                return { status: answer.status, body: Buffer.from(JSON.stringify(answer.body)) }
            },
            show: async () => true,
            apiOn: () => apiOn
        })
        expect(await remote.saveText('h-mini', 'event', 'memory', 'new', 'abcdef01')).toEqual({ ok: true })
        expect(await remote.saveCommand('h-mini', 'event', 'claude', 'abcdef01')).toEqual({ ok: true })
        expect(calls).toEqual([
            'POST /v1/bots/event/files/memory {"text":"new","revision":"abcdef01"}',
            'POST /v1/bots/event/command {"command":"claude","revision":"abcdef01"}'
        ])
        answer = { status: 409, body: { error: { code: 'bot_file_changed', message: 'MEMORY.md changed.' } } }
        expect(await remote.saveText('h-mini', 'event', 'memory', 'new', 'abcdef01')).toEqual({ ok: false, changed: true, message: 'Mac mini: MEMORY.md changed.' })
        answer = { status: 404, body: { error: { code: 'no_route', message: 'no' } } }
        expect((await remote.saveText('h-mini', 'event', 'soul', 'new', 'abcdef01') as { message: string }).message).toContain('older CLI Manager')
        calls.length = 0
        expect(await remote.saveText('h-mini', 'event', '../x', 'new', 'abcdef01')).toMatchObject({ ok: false })
        expect(await remote.saveText('h-mini', '../event', 'soul', 'new', 'abcdef01')).toMatchObject({ ok: false })
        apiOn = false
        expect((await remote.saveText('h-mini', 'event', 'soul', 'new', 'abcdef01') as { message: string }).message).toContain('Control API is off')
        expect(calls).toEqual([])
    })

    test("a remote bot's mark: read → its session's connection, a failed read → cannot be read, API off → not asked", () => {
        expect(remoteBotConnection({ problem: null }, undefined)).toEqual({ state: 'connected', words: 'connected' })
        expect(remoteBotConnection({ problem: null }, 'waiting').state).toBe('waiting')
        expect(remoteBotConnection({ problem: 'ssh: no route' }, 'connected')).toEqual({ state: 'failing', words: 'cannot be read — ssh: no route' })
        expect(remoteBotConnection({ problem: 'off', apiOff: true }, undefined).state).toBe('waiting')
    })

    test('the new-job form as `clim cron new`: a shell reads back every value', () => {
        const base = { name: "Wake scout's $HOME", schedule: '0 9 * * 1-5', missed: { policy: 'once', withinMinutes: 360 } }
        const argv = (line: string): string[] => {
            const out = execFileSync('/bin/sh', ['-c', `clim() { for a in "$@"; do printf '%s\\0' "$a"; done; }\n${line}`], { encoding: 'utf-8' })
            return out.split('\0').slice(0, -1)
        }
        const bot = { ...base, mode: 'bot', bot: 'scout', task: 'prompt', prompt: 'Look `here`\n"and" there' }
        expect(argv(climCronNew(bot)!)).toEqual(['cron', 'new', "Wake scout's $HOME", '--schedule', '0 9 * * 1-5', '--bot', 'scout', '--prompt', 'Look `here`\n"and" there'])
        expect(argv(climCronNew({ ...base, mode: 'bot', bot: 'scout', task: 'tidy', missed: { policy: 'skip', withinMinutes: 360 } })!)).toEqual(
            ['cron', 'new', "Wake scout's $HOME", '--schedule', '0 9 * * 1-5', '--bot', 'scout', '--tidy', '--missed', 'skip'])
        expect(argv(climCronNew({ ...base, mode: 'new', cwd: '/a b', agent: 'claude', template: '', prompt: 'go', missed: { policy: 'once', withinMinutes: 60 } })!)).toEqual(
            ['cron', 'new', "Wake scout's $HOME", '--schedule', '0 9 * * 1-5', '--cwd', '/a b', '--agent', 'claude', '--prompt', 'go', '--within', '60'])
        expect(argv(climCronNew({ ...base, mode: 'attach', loopProjectId: 'l1', prompt: 'go' })!)).toContain('--loop')
        expect(climCronNew({ ...bot, name: '--x' })).toBeNull()
        expect(cronForAgent({ ...bot, name: '--x' })).not.toContain('clim cron new')
        expect(cronApiBody(bot)).toEqual({ ...base, mode: 'bot', bot: 'scout', prompt: bot.prompt })
        expect(cronForAgent(bot)).toContain(`POST /v1/crons ${JSON.stringify(cronApiBody(bot))}`)
        expect(cronMissing({ ...bot, name: ' ', prompt: '' })).toEqual(['a name', 'a prompt'])
        expect(cronMissing(bot)).toEqual([])
    })

    test('the service answers the bot as read after the save', async () => {
        const bots = new BotService({ root: () => root, sessions: () => [], itemCounts: () => ({ open: 0, needsYou: 0 }) } as never)
        const service = Object.assign(Object.create(ControlApiService.prototype), { deps: { bots: () => bots } }) as ControlApiService
        const saved = await service.saveBotText('scout', 'memory', { text: '- three\n', revision: shown().memory!.revision! })
        expect(saved.details.memory!.text).toBe('- three\n')
        expect(saved.bot.memory!.lines).toBe(1)
    })
})
