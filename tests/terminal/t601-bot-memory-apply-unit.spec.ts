import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { botMemoryView, botTidyDraftPrint, botTidyRequest, takeTidyLock, tidyBotMemory, tidyRunState, undoBotMemoryTidy } from '../../src/main/botMemory'
import { createBotHome } from '../../src/main/botHomes'
import { EventEmitter } from 'events'
import { BotService, type BotServiceDeps } from '../../src/main/BotService'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { CronService, type CronServiceDeps } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import { BOT_TIDY_FAILURE_LIMIT, BOT_TIDY_PROMPT, BOT_TIDY_READD_MS, botTidyPrompt, type BotTidyDraftPrint } from '../../src/shared/botMemoryTidy'
import type { TidyRunState } from '../../src/main/CronService'
import type { BotTidyResult } from '../../src/main/botMemory'

/**
 * T601 — writing a tidy-up and undoing it (PR 5 of the bots plan, 2026-12-17; decision 0027 «Tidying»), without
 * Electron, on real folders: the draft from the home's draft.json or the request · a dry run writes nothing · MEMORY.md
 * as it was goes to history/, the retired and merged-away lines to memory/archive.md, one log line, the draft to applied/
 * · Undo puts MEMORY.md and the archive back byte for byte, once · MEMORY.md changed after the tidy-up → 409
 * memory_changed and nothing written · a link anywhere in the way is refused · a refused draft is logged · the re-add
 * guard reads the log (an undone tidy-up's lines are free again) · Autocron's tidy task: the prompt, an empty prompt
 * kept, switched off after ten failed runs in a row.
 */

const tempDirs: string[] = []
function tempDir(): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t601-')))
    tempDirs.push(dir)
    return dir
}
test.afterAll(() => {
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const NOW = Date.UTC(2026, 11, 17, 3, 0)
/** Kept by every draft here, so a fifth of the lines leaves room for the two that go. */
const FILLER = Array.from({ length: 6 }, (_, i) => `- 2026-12-0${i + 1} Filler fact ${i + 1}`)
const MEMORY = [
    '# Notes',
    'Call me Hun — no honorifics.',
    '- 2026-12-16 The release goes out on Fridays',
    '- 2026-12-15 Deploy of v1.52 is in progress',
    '- 2026-12-14 The staging database is called stage-2',
    '- 2026-12-13 The staging database is named stage-2',
    ...FILLER,
    ''
].join('\n')
const DRAFT = {
    keep: [...FILLER, '2026-12-16 The release goes out on Fridays'],
    retire: ['2026-12-15 Deploy of v1.52 is in progress'],
    merge: [{ from: ['2026-12-14 The staging database is called stage-2', '2026-12-13 The staging database is named stage-2'], into: '2026-12-14 Staging database: stage-2' }],
    add: ['2026-12-17 Likes a summary table first']
}

/** «주인: 아침에 보고» as an editor saves it in CP949. */
const OWNER_CP949 = Buffer.from([0xc1, 0xd6, 0xc0, 0xce, 0x3a, 0x20, 0xbe, 0xc6, 0xc4, 0xa7, 0xbf, 0xa1, 0x20, 0xba, 0xb8, 0xb0, 0xed, 0x0a])

function makeBot(memory = MEMORY): string {
    const root = tempDir()
    const made = createBotHome(root, { name: 'scout', soul: 'I scout.' })
    if (!made.ok) throw new Error(made.message)
    fs.writeFileSync(path.join(made.home, 'MEMORY.md'), memory)
    return made.home
}

function writeDraft(home: string, draft: unknown): void {
    fs.mkdirSync(path.join(home, '.climanager', 'tidy'), { recursive: true })
    fs.writeFileSync(path.join(home, '.climanager', 'tidy', 'draft.json'), JSON.stringify(draft))
}

function codeOf(work: () => unknown): string {
    try {
        work()
        return 'ok'
    } catch (error) {
        if (error instanceof ControlApiError) return `${error.status} ${error.code}`
        throw error
    }
}

const read = (home: string, rel: string) => fs.readFileSync(path.join(home, rel), 'utf-8')
const logLines = (home: string) => read(home, '.climanager/tidy/log.jsonl').trim().split('\n').map((line) => JSON.parse(line))
/** This process's start as botMemory records it in a lock. */
const STARTED = Date.now() - Math.round(process.uptime() * 1000)
const lockBody = (over: Partial<{ token: string; pid: number; started: number; at: number }> = {}) =>
    JSON.stringify({ token: 'held', pid: process.pid, started: STARTED, at: Date.now(), ...over })

test.describe('T601 bot memory apply and undo', () => {
    test('dry run: the same summary, nothing written', () => {
        const home = makeBot()
        writeDraft(home, DRAFT)
        const dry = tidyBotMemory(home, { dry: true, now: NOW })
        expect(dry).toMatchObject({ dry: true, applied: false, linesBefore: 12, linesAfter: 11, kept: 7, merged: { groups: 1, lines: 2 }, draftFrom: 'file' })
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        expect(fs.existsSync(path.join(home, 'memory'))).toBe(false)
        expect(fs.existsSync(path.join(home, '.climanager/tidy/log.jsonl'))).toBe(false)
        expect(fs.existsSync(path.join(home, '.climanager/tidy/draft.json'))).toBe(true)
    })

    test('apply → history, archive, log, applied/; undo → MEMORY.md and the archive byte for byte; a second undo is refused', () => {
        const home = makeBot()
        writeDraft(home, DRAFT)
        expect(botMemoryView(home)).toEqual({ lines: 12, tidiedAt: null, canUndo: false, changedSinceTidy: false, lastRefusal: null })
        const applied = tidyBotMemory(home, { now: NOW })
        expect(applied).toMatchObject({ applied: true, retired: ['- 2026-12-15 Deploy of v1.52 is in progress'], added: ['- 2026-12-17 Likes a summary table first', '- 2026-12-14 Staging database: stage-2'] })
        const id = applied.id!
        expect(read(home, 'MEMORY.md')).toBe(
            ['# Notes', 'Call me Hun — no honorifics.', '- 2026-12-17 Likes a summary table first', '- 2026-12-16 The release goes out on Fridays', '- 2026-12-14 Staging database: stage-2', ...FILLER, ''].join('\n')
        )
        expect(read(home, `.climanager/tidy/history/${id}.md`)).toBe(MEMORY)
        const today = (() => {
            const d = new Date(NOW)
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        })()
        expect(read(home, 'memory/archive.md')).toBe(
            [
                '# Archive',
                `- 2026-12-15 Deploy of v1.52 is in progress · retired ${today}`,
                `- 2026-12-14 The staging database is called stage-2 · merged ${today}`,
                `- 2026-12-13 The staging database is named stage-2 · merged ${today}`,
                ''
            ].join('\n')
        )
        expect(fs.existsSync(path.join(home, '.climanager/tidy/draft.json'))).toBe(false)
        expect(JSON.parse(read(home, `.climanager/tidy/applied/${id}.json`))).toEqual(DRAFT)
        const [entry] = logLines(home)
        expect(entry).toMatchObject({ kind: 'apply', id, at: NOW, kept: 7, added: 2, linesBefore: 12, linesAfter: 11, history: `.climanager/tidy/history/${id}.md` })
        expect(entry.mergedAway).toEqual(['- 2026-12-14 The staging database is called stage-2', '- 2026-12-13 The staging database is named stage-2'])
        expect(entry.retired).toEqual(['- 2026-12-15 Deploy of v1.52 is in progress'])
        expect(fs.statSync(path.join(home, '.climanager/tidy/log.jsonl')).mode & 0o777).toBe(0o600)
        expect(botMemoryView(home)).toEqual({ lines: 11, tidiedAt: NOW, canUndo: true, changedSinceTidy: false, lastRefusal: null })

        expect(undoBotMemoryTidy(home, NOW + 1)).toEqual({ undone: id, lines: 12 })
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        expect(fs.existsSync(path.join(home, 'memory/archive.md'))).toBe(false)
        expect(logLines(home).at(-1)).toEqual({ kind: 'undo', id, at: NOW + 1 })
        expect(botMemoryView(home)).toMatchObject({ lines: 12, tidiedAt: null, canUndo: false })
        expect(codeOf(() => undoBotMemoryTidy(home))).toBe('409 nothing_to_undo')
    })

    test('an archive that was there before gets back exactly what it had', () => {
        const home = makeBot()
        fs.mkdirSync(path.join(home, 'memory'))
        const before = '# Archive\n- 2026-11-01 old line · retired 2026-11-02\n(no newline at the end)'
        fs.writeFileSync(path.join(home, 'memory/archive.md'), before)
        tidyBotMemory(home, { draft: DRAFT, now: NOW })
        expect(read(home, 'memory/archive.md').startsWith(`${before}\n- 2026-12-15`)).toBe(true)
        undoBotMemoryTidy(home, NOW + 1)
        expect(read(home, 'memory/archive.md')).toBe(before)
    })

    test('MEMORY.md changed after the tidy-up: undo is refused with memory_changed and writes nothing', () => {
        const home = makeBot()
        const applied = tidyBotMemory(home, { draft: DRAFT, now: NOW })
        expect(applied.draftFrom).toBe('request')
        const edited = `${read(home, 'MEMORY.md')}- 2026-12-17 A line the owner added\n`
        fs.writeFileSync(path.join(home, 'MEMORY.md'), edited)
        const archive = read(home, 'memory/archive.md')
        expect(botMemoryView(home)).toMatchObject({ canUndo: false, changedSinceTidy: true })
        expect(codeOf(() => undoBotMemoryTidy(home))).toBe('409 memory_changed')
        expect(read(home, 'MEMORY.md')).toBe(edited)
        expect(read(home, 'memory/archive.md')).toBe(archive)
        expect(logLines(home).map((entry) => entry.kind)).toEqual(['apply'])
    })

    test('bots-care 12-21 — the home\'s tidy request carries its MEMORY.md numbers and the newest refusal, gone after a tidy-up', () => {
        const home = makeBot()
        expect(botTidyRequest(home)).toBe(botTidyPrompt(MEMORY))
        expect(botTidyRequest(home)).toContain('MEMORY.md has 10 list lines, 10 of yours with a date')
        writeDraft(home, { ...DRAFT, retire: [...DRAFT.retire, 'Call me Hun — no honorifics.'] })
        expect(codeOf(() => tidyBotMemory(home, { now: NOW }))).toBe('400 person_line')
        expect(botTidyRequest(home)).toBe(botTidyPrompt(MEMORY, botMemoryView(home).lastRefusal))
        expect(botTidyRequest(home)).toContain('The last draft was refused (person_line): ')
        writeDraft(home, DRAFT)
        tidyBotMemory(home, { now: NOW + 10 })
        expect(botTidyRequest(home)).not.toContain('was refused')
    })

    test('bots-care 12-21 — the move to an owner section applies like any tidy-up: logged with its counts, the draft kept, undone byte for byte', () => {
        const legacy = ['# MEMORY — scout', '', '- 사람 메모: 짧게 보고한다.', '- clim open 이름 21자 이상이면 종료 2.', '- 2026-12-20 같은 보고가 다시 올 수 있다', ''].join('\n')
        const home = makeBot(legacy)
        const move = {
            keep: ['2026-12-20 같은 보고가 다시 올 수 있다'],
            owner: ['사람 메모: 짧게 보고한다.'],
            date: [{ from: 'clim open 이름 21자 이상이면 종료 2.', into: '2026-12-21 clim open 이름 21자 이상이면 종료 2. (추정)' }]
        }
        const dry = tidyBotMemory(home, { dry: true, draft: move, now: NOW })
        expect(dry).toMatchObject({ dry: true, applied: false, dated: 1, owned: 1, linesBefore: 4, linesAfter: 6 })
        expect(read(home, 'MEMORY.md')).toBe(legacy)
        const done = tidyBotMemory(home, { draft: move, now: NOW })
        expect(done).toMatchObject({ applied: true, dated: 1, owned: 1 })
        expect(read(home, 'MEMORY.md')).toContain('## 주인\n- 사람 메모: 짧게 보고한다.\n\n## 기억')
        expect(read(home, 'MEMORY.md')).toContain('- 2026-12-21 clim open 이름 21자 이상이면 종료 2. (추정)')
        expect(fs.existsSync(path.join(home, 'memory/archive.md'))).toBe(false)
        expect(logLines(home).at(-1)).toMatchObject({ kind: 'apply', dated: 1, owned: 1, retired: [], mergedAway: [] })
        expect(JSON.parse(read(home, `.climanager/tidy/applied/${done.id}.json`))).toMatchObject({ owner: move.owner, date: move.date })
        expect(read(home, `.climanager/tidy/history/${done.id}.md`)).toBe(legacy)
        undoBotMemoryTidy(home, NOW + 1)
        expect(read(home, 'MEMORY.md')).toBe(legacy)
        writeDraft(home, move)
        expect(codeOf(() => tidyBotMemory(home, { now: NOW + 2 }))).toBe('400 move_not_allowed')
        expect(read(home, 'MEMORY.md')).toBe(legacy)
    })

    test('a refused draft is logged and shown; no draft is 404; a draft that is not JSON is bad_draft', () => {
        const home = makeBot()
        expect(codeOf(() => tidyBotMemory(home, { now: NOW }))).toBe('404 no_draft')
        writeDraft(home, { ...DRAFT, retire: [...DRAFT.retire, 'Call me Hun — no honorifics.'] })
        expect(codeOf(() => tidyBotMemory(home, { now: NOW }))).toBe('400 person_line')
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        expect(botMemoryView(home).lastRefusal).toMatchObject({ at: NOW, code: 'person_line' })
        expect(codeOf(() => tidyBotMemory(home, { dry: true, now: NOW + 5 }))).toBe('400 person_line')
        expect(logLines(home)).toHaveLength(1)
        fs.writeFileSync(path.join(home, '.climanager/tidy/draft.json'), '{ not json')
        expect(codeOf(() => tidyBotMemory(home, { now: NOW + 9 }))).toBe('400 bad_draft')
        writeDraft(home, DRAFT)
        tidyBotMemory(home, { now: NOW + 10 })
        expect(botMemoryView(home).lastRefusal).toBeNull()
    })

    test('the re-add guard reads the log: a retired line comes back only after 14 days or once its tidy-up is undone', () => {
        const home = makeBot()
        tidyBotMemory(home, { draft: DRAFT, now: NOW })
        const comeBack = {
            keep: [...FILLER, '2026-12-17 Likes a summary table first', '2026-12-16 The release goes out on Fridays', '2026-12-14 Staging database: stage-2'],
            add: ['2026-12-17 Deploy of v1.52 is in progress']
        }
        expect(codeOf(() => tidyBotMemory(home, { draft: comeBack, dry: true, now: NOW + 1000 }))).toBe('400 readded')
        expect(codeOf(() => tidyBotMemory(home, { draft: comeBack, dry: true, now: NOW + BOT_TIDY_READD_MS + 1 }))).toBe('ok')
        undoBotMemoryTidy(home, NOW + 2000)
        writeDraft(home, { keep: [...DRAFT.keep, ...DRAFT.merge[0].from], retire: DRAFT.retire, add: [] })
        tidyBotMemory(home, { now: NOW + 3000 })
        undoBotMemoryTidy(home, NOW + 4000)
        const again = { keep: [...DRAFT.keep, ...DRAFT.retire, ...DRAFT.merge[0].from], add: ['2026-12-17 Deploy of v1.52 is in progress again'] }
        expect(codeOf(() => tidyBotMemory(home, { draft: again, dry: true, now: NOW + 5000 }))).toBe('ok')
    })

    test('links are refused: MEMORY.md, the draft, the tidy folder, the memory folder', () => {
        const outside = tempDir()
        fs.writeFileSync(path.join(outside, 'elsewhere.md'), MEMORY)

        const linkedMemory = makeBot()
        fs.rmSync(path.join(linkedMemory, 'MEMORY.md'))
        fs.symlinkSync(path.join(outside, 'elsewhere.md'), path.join(linkedMemory, 'MEMORY.md'))
        expect(codeOf(() => tidyBotMemory(linkedMemory, { draft: DRAFT, now: NOW }))).toBe('409 not_plain')
        expect(fs.readFileSync(path.join(outside, 'elsewhere.md'), 'utf-8')).toBe(MEMORY)

        const linkedDraft = makeBot()
        fs.mkdirSync(path.join(linkedDraft, '.climanager', 'tidy'), { recursive: true })
        fs.writeFileSync(path.join(outside, 'draft.json'), JSON.stringify(DRAFT))
        fs.symlinkSync(path.join(outside, 'draft.json'), path.join(linkedDraft, '.climanager/tidy/draft.json'))
        expect(codeOf(() => tidyBotMemory(linkedDraft, { now: NOW }))).toBe('409 not_plain')

        const linkedTidy = makeBot()
        fs.mkdirSync(path.join(linkedTidy, '.climanager'))
        fs.mkdirSync(path.join(outside, 'tidy'))
        fs.symlinkSync(path.join(outside, 'tidy'), path.join(linkedTidy, '.climanager/tidy'))
        expect(codeOf(() => tidyBotMemory(linkedTidy, { draft: DRAFT, now: NOW }))).toBe('409 not_plain')
        expect(fs.readdirSync(path.join(outside, 'tidy'))).toEqual([])
        expect(read(linkedTidy, 'MEMORY.md')).toBe(MEMORY)

        const linkedArchive = makeBot()
        fs.mkdirSync(path.join(outside, 'mem'))
        fs.symlinkSync(path.join(outside, 'mem'), path.join(linkedArchive, 'memory'))
        expect(codeOf(() => tidyBotMemory(linkedArchive, { draft: DRAFT, now: NOW }))).toBe('409 not_plain')
        expect(fs.readdirSync(path.join(outside, 'mem'))).toEqual([])
        expect(read(linkedArchive, 'MEMORY.md')).toBe(MEMORY)
    })

    test('a log entry pointing outside the home is not undone', () => {
        const home = makeBot()
        const applied = tidyBotMemory(home, { draft: DRAFT, now: NOW })
        const log = path.join(home, '.climanager/tidy/log.jsonl')
        const entry = JSON.parse(fs.readFileSync(log, 'utf-8').trim())
        fs.writeFileSync(log, `${JSON.stringify({ ...entry, history: '../../../etc/passwd' })}\n`)
        expect(applied.id).toBeTruthy()
        expect(codeOf(() => undoBotMemoryTidy(home))).toBe('409 nothing_to_undo')
    })
})

test.describe('T601 through the Control API service and MCP', () => {
    test('bot_memory_tidy (dry, then for real) and bot_memory_undo; refusals are tool errors with the code', async () => {
        const home = makeBot()
        const root = path.dirname(home)
        const bots = new BotService({
            root: () => root,
            sessions: () => [],
            itemCounts: () => ({ open: 0, needsYou: 0 }),
            now: () => NOW
        } as unknown as BotServiceDeps)
        const data: Record<string, unknown> = { workspaces: [] }
        const keyStore = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
        const quiet = new Proxy({}, { get: () => () => false })
        const api = new ControlApiService({
            store: keyStore,
            terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
            mirror: quiet, broadcast: () => {}, hookStatus: () => null, relations: quiet,
            sessionFolders: { list: () => [] }, inbox: quiet, checklists: new ChecklistStore(keyStore), remoteHosts: () => [],
            bots: () => bots
        } as unknown as ControlApiDeps)
        const call = async (name: string, args: Record<string, unknown>) => {
            const parsed = (await handleMcpBody(api, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }), '1.0', 't601', new AbortController().signal)) as { result: { content: Array<{ text: string }>; isError?: boolean } }
            return parsed.result
        }
        const dry = await call('bot_memory_tidy', { name: 'scout', draft: DRAFT, dry: true })
        expect(dry.isError).toBeFalsy()
        expect(JSON.parse(dry.content[0].text)).toMatchObject({ dry: true, applied: false, linesAfter: 11 })
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        const applied = await call('bot_memory_tidy', { name: 'scout', draft: DRAFT })
        expect(JSON.parse(applied.content[0].text)).toMatchObject({ applied: true })
        expect(api.botMemory('scout').memory).toMatchObject({ lines: 11, canUndo: true })
        expect(api.listBots().bots[0].memory).toMatchObject({ lines: 11, tidiedAt: NOW })
        const refused = await call('bot_memory_tidy', { name: 'scout', draft: { keep: ['nothing like it'] } })
        expect(refused.isError).toBe(true)
        expect(refused.content[0].text).toContain('not_in_memory')
        expect((await call('bot_memory_tidy', { name: 'nobody' })).isError).toBe(true)
        const undone = await call('bot_memory_undo', { name: 'scout' })
        expect(JSON.parse(undone.content[0].text)).toMatchObject({ lines: 12 })
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        expect((await call('bot_memory_undo', { name: 'scout' })).content[0].text).toContain('nothing_to_undo')
    })
})

test.describe('T601 review fixes', () => {
    test('review 2 — MEMORY.md changed between the check and the write: 409 memory_changed, nothing written', () => {
        const home = makeBot()
        const edited = `${MEMORY}- 2026-12-17 Added by hand meanwhile\n`
        expect(codeOf(() => tidyBotMemory(home, { draft: DRAFT, now: NOW, afterCheck: () => fs.writeFileSync(path.join(home, 'MEMORY.md'), edited) }))).toBe('409 memory_changed')
        expect(read(home, 'MEMORY.md')).toBe(edited)
        expect(fs.existsSync(path.join(home, 'memory/archive.md'))).toBe(false)
        expect(fs.readdirSync(path.join(home, '.climanager/tidy/history'))).toEqual([])
        expect(fs.readdirSync(path.join(home, '.climanager/tidy/applied'))).toEqual([])
        expect(fs.existsSync(path.join(home, '.climanager/tidy/log.jsonl'))).toBe(false)
    })

    test('review 2 — the tidy lock: held by a live process → 409 tidy_busy, nothing written; left by a dead one → taken over and removed after', () => {
        const home = makeBot()
        fs.mkdirSync(path.join(home, '.climanager/tidy'), { recursive: true })
        const lock = path.join(home, '.climanager/tidy/lock')
        fs.writeFileSync(lock, lockBody({ pid: process.pid }))
        expect(codeOf(() => tidyBotMemory(home, { draft: DRAFT, now: NOW }))).toBe('409 tidy_busy')
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        expect(codeOf(() => undoBotMemoryTidy(home))).toBe('409 tidy_busy')
        fs.writeFileSync(lock, lockBody({ pid: 999999 }))
        expect(codeOf(() => tidyBotMemory(home, { draft: DRAFT, now: NOW }))).toBe('ok')
        expect(fs.existsSync(lock)).toBe(false)
    })

    test('review 3 — a link at applied/ or history/ is found before anything is written', () => {
        const outside = tempDir()
        for (const folder of ['applied', 'history']) {
            const home = makeBot()
            fs.mkdirSync(path.join(home, '.climanager/tidy'), { recursive: true })
            fs.mkdirSync(path.join(outside, folder))
            fs.symlinkSync(path.join(outside, folder), path.join(home, `.climanager/tidy/${folder}`))
            writeDraft(home, DRAFT)
            expect(codeOf(() => tidyBotMemory(home, { now: NOW }))).toBe('409 not_plain')
            expect(read(home, 'MEMORY.md')).toBe(MEMORY)
            expect(fs.existsSync(path.join(home, 'memory'))).toBe(false)
            expect(fs.existsSync(path.join(home, '.climanager/tidy/draft.json'))).toBe(true)
            expect(fs.readdirSync(path.join(outside, folder))).toEqual([])
        }
    })

    test('review 4 — what is kept of the draft is the checked draft, not the file as written', () => {
        const home = makeBot()
        const staging = DRAFT.merge[0].from
        const written = `{"retire": ${JSON.stringify(DRAFT.retire)},\n  "keep": ${JSON.stringify([...DRAFT.keep, ...staging])}}`
        fs.mkdirSync(path.join(home, '.climanager/tidy'), { recursive: true })
        fs.writeFileSync(path.join(home, '.climanager/tidy/draft.json'), written)
        const applied = tidyBotMemory(home, { now: NOW })
        const kept = read(home, `.climanager/tidy/applied/${applied.id}.json`)
        expect(kept).not.toBe(written)
        expect(JSON.parse(kept)).toEqual({ keep: [...DRAFT.keep, ...staging], merge: [], retire: DRAFT.retire, add: [] })
        expect(Object.keys(JSON.parse(kept))).toEqual(['keep', 'merge', 'retire', 'add'])
        const other = makeBot()
        writeDraft(other, { ...DRAFT, merge: [{ ...DRAFT.merge[0], note: 'not a field' }] })
        expect(codeOf(() => tidyBotMemory(other, { now: NOW }))).toBe('400 bad_draft')
        expect(fs.readdirSync(path.join(other, '.climanager/tidy')).sort()).toEqual(['draft.json', 'log.jsonl'])
    })

    test('review 6 — undo takes out only the tidy-up\'s stretch of the archive: later lines stay, an earlier identical block stays, an edit inside it is refused', () => {
        const home = makeBot()
        const today = (() => {
            const d = new Date(NOW)
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        })()
        const block = [`- 2026-12-15 Deploy of v1.52 is in progress · retired ${today}`, `- 2026-12-14 The staging database is called stage-2 · merged ${today}`, `- 2026-12-13 The staging database is named stage-2 · merged ${today}`, ''].join('\n')
        fs.mkdirSync(path.join(home, 'memory'))
        const before = `# Archive\n${block}`
        fs.writeFileSync(path.join(home, 'memory/archive.md'), before)
        tidyBotMemory(home, { draft: DRAFT, now: NOW })
        expect(read(home, 'memory/archive.md')).toBe(before + block)
        const later = '- 2026-12-17 A line the bot filed later\n'
        fs.appendFileSync(path.join(home, 'memory/archive.md'), later)
        undoBotMemoryTidy(home, NOW + 1)
        expect(read(home, 'memory/archive.md')).toBe(before + later)
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)

        const edited = makeBot()
        tidyBotMemory(edited, { draft: DRAFT, now: NOW })
        const archive = read(edited, 'memory/archive.md')
        const tampered = archive.replace('Deploy of v1.52', 'Deploy of v1.53')
        fs.writeFileSync(path.join(edited, 'memory/archive.md'), tampered)
        const tidied = read(edited, 'MEMORY.md')
        expect(codeOf(() => undoBotMemoryTidy(edited))).toBe('409 archive_changed')
        expect(read(edited, 'MEMORY.md')).toBe(tidied)
        expect(read(edited, 'memory/archive.md')).toBe(tampered)
    })

    test('review 8 — a line a merge took out is guarded against coming back too', () => {
        const home = makeBot()
        tidyBotMemory(home, { draft: DRAFT, now: NOW })
        const back = {
            keep: [...FILLER, '2026-12-17 Likes a summary table first', '2026-12-16 The release goes out on Fridays', '2026-12-14 Staging database: stage-2'],
            add: ['2026-12-17 The staging database is called stage-2']
        }
        expect(codeOf(() => tidyBotMemory(home, { draft: back, dry: true, now: NOW + 1000 }))).toBe('400 readded')
    })
})

function fakeStore(initial: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...initial }
    return { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value), data }
}

test.describe('T601 Autocron tidy task', () => {
    test('a tidy job needs no prompt, stores an empty one, and is only for bot jobs; switching to a prompt needs one', () => {
        const store = new CronStore(fakeStore())
        const made = store.create({ name: 'Night', schedule: '0 3 * * *', mode: 'bot', bot: 'scout', task: 'tidy' }, 'app')
        if (!made.ok) throw new Error(made.message)
        expect(made.job).toMatchObject({ mode: 'bot', bot: 'scout', task: 'tidy', prompt: '' })
        expect(store.create({ name: 'X', schedule: '0 3 * * *', mode: 'new', agent: 'claude', cwd: '/w', prompt: 'go', task: 'tidy' }, 'app')).toMatchObject({ ok: false })
        expect(store.create({ name: 'Y', schedule: '0 3 * * *', mode: 'bot', bot: 'scout', task: 'sweep', prompt: 'go' }, 'app')).toMatchObject({ ok: false })
        expect(store.update(made.job.id, { task: 'prompt' })).toMatchObject({ ok: false })
        const prompt = store.update(made.job.id, { task: 'prompt', prompt: 'morning round' })
        expect(prompt.ok && prompt.job).toMatchObject({ prompt: 'morning round' })
        expect(prompt.ok && prompt.job.task).toBeUndefined()
        const back = store.update(made.job.id, { task: 'tidy' })
        expect(back.ok && back.job).toMatchObject({ task: 'tidy', prompt: '' })
        const away = store.update(made.job.id, { mode: 'new', agent: 'claude', cwd: '/w', prompt: 'go' })
        expect(away.ok && away.job.task).toBeUndefined()
    })

    const PRINT: BotTidyDraftPrint = { ino: 1, size: 10, mtimeMs: 1, hash: 'a', json: true }

    function tidyHarness() {
        const store = new CronStore(fakeStore())
        const made = store.create({ name: 'Night', schedule: '0 3 * * *', mode: 'bot', bot: 'scout', task: 'tidy' }, 'app')
        if (!made.ok) throw new Error(made.message)
        const woken: string[] = []
        const notes: string[] = []
        const h = {
            store,
            woken,
            notes,
            wakeFails: false,
            before: null as BotTidyDraftPrint | null,
            prompt: null as ((name: string) => string) | null,
            state: (): TidyRunState => ({ draft: PRINT }),
            apply: async (_input: { expect: BotTidyDraftPrint; proceed: () => boolean }): Promise<BotTidyResult> => ({ dry: false, applied: true, id: 'x', linesBefore: 12, linesAfter: 11, kept: 7, merged: { groups: 1, lines: 2 }, retired: ['- a'], added: ['- b'], dated: 0, owned: 0, warnings: [], draftFrom: 'file' }),
            service: undefined as unknown as CronService
        }
        h.service = new CronService({
            store,
            openSession: async () => { throw new Error('never') },
            loops: () => ({ projects: [], sessions: [] }),
            typeIntoLoop: async () => 'gone',
            hasTerminal: () => false,
            attachedPty: () => 'pty',
            loopRefusal: async () => null,
            ensureMainWindow: async () => {},
            apiOn: () => false,
            notify: (title) => void notes.push(title),
            focusSession: () => true,
            timing: { tidyWaitMs: 60, tidyPollMs: 5, tidySettleMs: 0 },
            bots: {
                wake: async (name, prompt) => {
                    woken.push(`${name}:${prompt}`)
                    if (h.wakeFails) throw new ControlApiError(409, 'awaiting_input', 'The screen shows a question or menu.')
                    return { status: 'typed', sessionId: 's-bot', promptSent: true }
                },
                exists: (name) => name === 'scout',
                tidy: {
                    print: () => h.before,
                    state: () => h.state(),
                    apply: (_name, input) => h.apply(input),
                    prompt: (name: string) => (h.prompt ? h.prompt(name) : BOT_TIDY_PROMPT)
                }
            }
        })
        return h
    }

    /** Runs the job now and waits for the outcome the run records after the wake. */
    async function runAndSettle(h: ReturnType<typeof tidyHarness>) {
        const run = await h.service.runNow('Night')
        await expect.poll(() => h.store.runs()[0]?.note ?? '', { timeout: 5_000 }).not.toContain('waiting for its draft')
        return h.store.runs().find((r) => r.id === run.id)!
    }

    test('bots-care 12-21 — a move\'s run note counts the dated lines and the lines moved to the owner section', async () => {
        const h = tidyHarness()
        const base = await h.apply({ expect: PRINT, proceed: () => true })
        h.apply = async () => ({ ...base, dated: 3, owned: 2 })
        expect((await runAndSettle(h)).note).toBe('tidied: 12 → 11 lines (kept 7 · merged 2 · retired 1 · added 1 · dated 3 · to owner 2)')
    })

    test('bots-care 12-21 — a tidy run types the bot\'s own request when the build gives one', async () => {
        const h = tidyHarness()
        h.prompt = (name) => `${BOT_TIDY_PROMPT} This time: for ${name}.`
        await runAndSettle(h)
        expect(h.woken).toEqual([`scout:${BOT_TIDY_PROMPT} This time: for scout.`])
    })

    test('review 1+5 — the app waits for the draft and applies it; the run says what came of it (tidied, refused, no draft), the API off or not', async () => {
        const h = tidyHarness()
        const run = await runAndSettle(h)
        expect(h.woken).toEqual([`scout:${BOT_TIDY_PROMPT}`])
        expect(run).toMatchObject({ status: 'started', note: 'tidied: 12 → 11 lines (kept 7 · merged 2 · retired 1 · added 1)' })

        h.apply = async () => { throw new ControlApiError(400, 'person_line', '"Call me Hun" has no date.') }
        expect(await runAndSettle(h)).toMatchObject({ status: 'failed', note: 'draft refused: person_line — "Call me Hun" has no date.' })
        h.state = () => ({ refused: { code: 'readded', message: 'came back' } })
        expect(await runAndSettle(h)).toMatchObject({ status: 'failed', note: 'draft refused: readded — came back' })
        h.state = () => ({ applied: Date.now() })
        expect(await runAndSettle(h)).toMatchObject({ status: 'started', note: 'tidied (applied outside the run)' })
        h.state = () => 'pending'
        expect((await runAndSettle(h)).note).toContain('no draft within')
        expect(h.notes.filter((n) => n === 'Autocron failed: Night')).toHaveLength(3)
    })

    test(`review 1+5, 10 — refused drafts count: ${BOT_TIDY_FAILURE_LIMIT} in a row switch the job off; switched on again, the old ones no longer count`, async () => {
        const h = tidyHarness()
        h.apply = async () => { throw new ControlApiError(400, 'unhandled', 'left a line out') }
        for (let i = 0; i < BOT_TIDY_FAILURE_LIMIT - 1; i++) await runAndSettle(h)
        expect(h.store.get('Night')!.enabled).toBe(true)
        await runAndSettle(h)
        const stopped = h.service.get('Night')!
        expect(stopped.enabled).toBe(false)
        expect(stopped.problem).toContain(`switched off after ${BOT_TIDY_FAILURE_LIMIT} failed runs in a row`)
        expect(stopped.problem).toContain('unhandled')
        expect(h.notes).toContain('Autocron switched off: Night')
        const resumed = h.service.update('Night', { enabled: true })
        expect(resumed.ok && resumed.cron.problem).toBeUndefined()
        expect(h.store.get('Night')!.stoppedReason).toBeUndefined()
        await runAndSettle(h)
        expect(h.store.get('Night')!.enabled).toBe(true)
        h.wakeFails = true
        expect(await h.service.runNow('Night')).toMatchObject({ status: 'failed', note: 'The screen shows a question or menu.' })
        expect(h.store.get('Night')!.enabled).toBe(true)
    })

    test('a run while the last one still waits for its draft fails at once; the waiting one carries on', async () => {
        const h = tidyHarness()
        h.state = () => 'pending'
        const first = await h.service.runNow('Night')
        expect(first.note).toContain('waiting for its draft')
        expect(await h.service.runNow('Night')).toMatchObject({ status: 'failed', note: 'the previous run was still starting' })
        await expect.poll(() => h.store.runs().find((r) => r.id === first.id)?.note ?? '').toContain('no draft within')
    })

    test('a prompt job is never switched off by failures', async () => {
        const store = new CronStore(fakeStore())
        const made = store.create({ name: 'Round', schedule: '0 8 * * *', mode: 'bot', bot: 'scout', prompt: 'go' }, 'app')
        if (!made.ok) throw new Error(made.message)
        const service = new CronService({
            store,
            openSession: async () => { throw new Error('never') },
            loops: () => ({ projects: [], sessions: [] }),
            typeIntoLoop: async () => 'gone',
            hasTerminal: () => false,
            attachedPty: () => 'pty',
            loopRefusal: async () => null,
            ensureMainWindow: async () => {},
            apiOn: () => true,
            notify: () => {},
            focusSession: () => true,
            bots: { wake: async () => { throw new ControlApiError(409, 'input_busy', 'busy') }, exists: () => true }
        })
        for (let i = 0; i < BOT_TIDY_FAILURE_LIMIT + 2; i++) await service.runNow('Round')
        expect(store.get('Round')!.enabled).toBe(true)
    })
})

test.describe('T601 second review', () => {
    test('review2 1 — the lock is published whole; a live holder is 409; a reused pid, a dead one or an unreadable lock is taken over', () => {
        const home = makeBot()
        const release = takeTidyLock(home)
        const lock = path.join(home, '.climanager/tidy/lock')
        const held = JSON.parse(read(home, '.climanager/tidy/lock'))
        expect(held).toMatchObject({ pid: process.pid })
        expect(Math.abs(held.started - STARTED)).toBeLessThan(2_000)
        expect(codeOf(() => takeTidyLock(home))).toBe('409 tidy_busy')
        release()
        expect(fs.existsSync(lock)).toBe(false)

        fs.writeFileSync(lock, lockBody({ started: STARTED - 3_600_000 }))
        expect(codeOf(() => tidyBotMemory(home, { draft: DRAFT, dry: false, now: NOW }))).toBe('ok')
        expect(fs.existsSync(lock)).toBe(false)
        for (const body of [lockBody({ pid: 999_999 }), '', '42 1765940400000 old-format', lockBody({ at: Date.now() - 3 * 60_000 })]) {
            fs.writeFileSync(lock, body)
            const taken = takeTidyLock(home)
            expect(JSON.parse(read(home, '.climanager/tidy/lock')).pid).toBe(process.pid)
            taken()
        }
        expect(fs.readdirSync(path.join(home, '.climanager/tidy')).filter((name) => name.startsWith('.'))).toEqual([])
    })

    test('review2 1 — two take a stale lock at once: the later one finds the new owner\'s lock, puts it back and is 409', () => {
        const home = makeBot()
        const lock = path.join(home, '.climanager/tidy/lock')
        fs.mkdirSync(path.dirname(lock), { recursive: true })
        fs.writeFileSync(lock, lockBody({ pid: 999_999 }))
        let winner: (() => void) | undefined
        const late = codeOf(() => takeTidyLock(home, { beforeTakeOver: () => void (winner = takeTidyLock(home)) }))
        expect(late).toBe('409 tidy_busy')
        expect(winner).toBeDefined()
        const owner = read(home, '.climanager/tidy/lock')
        expect(JSON.parse(owner).pid).toBe(process.pid)
        expect(codeOf(() => takeTidyLock(home))).toBe('409 tidy_busy')
        winner!()
        expect(fs.existsSync(lock)).toBe(false)
        expect(fs.readdirSync(path.dirname(lock)).filter((name) => name.startsWith('.'))).toEqual([])
    })

    test('review2 4 — the draft is claimed before it is read: one the bot writes during the check stays, the claimed one is applied', () => {
        const home = makeBot()
        writeDraft(home, DRAFT)
        const newer = JSON.stringify({ keep: ['2026-12-17 Written while the app checked'] })
        const applied = tidyBotMemory(home, { now: NOW, afterCheck: () => fs.writeFileSync(path.join(home, '.climanager/tidy/draft.json'), newer) })
        expect(JSON.parse(read(home, `.climanager/tidy/applied/${applied.id}.json`))).toEqual(DRAFT_NORMAL)
        expect(read(home, '.climanager/tidy/draft.json')).toBe(newer)
        expect(fs.readdirSync(path.join(home, '.climanager/tidy')).filter((name) => name.startsWith('.'))).toEqual([])
    })

    test('review2 4 — a draft other than the one Autocron saw is 409 draft_changed and stays; a refused one goes back to draft.json', () => {
        const home = makeBot()
        writeDraft(home, { ...DRAFT, add: [] })
        const seen = botTidyDraftPrint(home)!
        writeDraft(home, DRAFT)
        expect(codeOf(() => tidyBotMemory(home, { now: NOW, expect: seen }))).toBe('409 draft_changed')
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        expect(JSON.parse(read(home, '.climanager/tidy/draft.json'))).toEqual(DRAFT)
        expect(codeOf(() => tidyBotMemory(home, { now: NOW, proceed: () => false }))).toBe('409 cancelled')
        expect(JSON.parse(read(home, '.climanager/tidy/draft.json'))).toEqual(DRAFT)
        writeDraft(home, { ...DRAFT, retire: [] })
        expect(codeOf(() => tidyBotMemory(home, { now: NOW }))).toBe('400 unhandled')
        expect(JSON.parse(read(home, '.climanager/tidy/draft.json'))).toEqual({ ...DRAFT, retire: [] })
        const current = botTidyDraftPrint(home)!
        writeDraft(home, DRAFT)
        expect(tidyRunState(home, NOW + 1, current)).toMatchObject({ draft: { size: JSON.stringify(DRAFT).length } })
        expect(tidyBotMemory(home, { now: NOW + 1, expect: botTidyDraftPrint(home)! }).applied).toBe(true)
        expect(fs.existsSync(path.join(home, '.climanager/tidy/draft.json'))).toBe(false)
    })

    for (const archiveThere of [false, true]) {
        test(`review2 5 — undo fails writing its log line: MEMORY.md and the archive both stay as the tidy-up left them (archive ${archiveThere ? 'there before' : 'made by it'})`, () => {
            const home = makeBot()
            if (archiveThere) {
                fs.mkdirSync(path.join(home, 'memory'))
                fs.writeFileSync(path.join(home, 'memory/archive.md'), '# Archive\n- 2026-11-01 Older\n')
            }
            tidyBotMemory(home, { draft: DRAFT, now: NOW })
            const memory = read(home, 'MEMORY.md')
            const archive = read(home, 'memory/archive.md')
            const log = path.join(home, '.climanager/tidy/log.jsonl')
            fs.chmodSync(log, 0o400)
            try {
                expect(() => undoBotMemoryTidy(home, NOW + 1)).toThrow(/EACCES|permission/i)
            } finally {
                fs.chmodSync(log, 0o600)
            }
            expect(read(home, 'MEMORY.md')).toBe(memory)
            expect(read(home, 'memory/archive.md')).toBe(archive)
            expect(fs.readdirSync(home).filter((name) => name.startsWith('.tidy-'))).toEqual([])
            expect(undoBotMemoryTidy(home, NOW + 2).undone).toBeTruthy()
            expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        })
    }
})

const DRAFT_NORMAL = { keep: DRAFT.keep, merge: DRAFT.merge, retire: DRAFT.retire, add: DRAFT.add }

test.describe('T601 second review — Autocron over a real home', () => {
    function realHarness(home: string, wake: () => void | Promise<void> = () => {}, now?: () => number) {
        const store = new CronStore(fakeStore())
        const made = store.create({ name: 'Night', schedule: '0 3 * * *', mode: 'bot', bot: 'scout', task: 'tidy' }, 'app')
        if (!made.ok) throw new Error(made.message)
        const service = new CronService({
            store,
            openSession: async () => { throw new Error('never') },
            loops: () => ({ projects: [], sessions: [] }),
            typeIntoLoop: async () => 'gone',
            hasTerminal: () => false,
            attachedPty: () => 'pty',
            loopRefusal: async () => null,
            ensureMainWindow: async () => {},
            apiOn: () => false,
            notify: () => {},
            focusSession: () => true,
            now,
            timing: { tidyWaitMs: 1_500, tidyPollMs: 20, tidySettleMs: 60, tidyBadSettleMs: 400 },
            bots: {
                wake: async () => {
                    await wake()
                    return { status: 'typed', sessionId: 's-bot', promptSent: true }
                },
                exists: () => true,
                tidy: {
                    print: () => botTidyDraftPrint(home),
                    state: (_name, since, before) => tidyRunState(home, since, before),
                    apply: async (_name, input) => tidyBotMemory(home, { ...input })
                }
            }
        })
        return { store, service }
    }
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

    test('MEMORY.md that is not UTF-8: a night asks the bot once and says why, ten such nights switch the job off, and saved as UTF-8 it goes again', async () => {
        const home = makeBot()
        const broken = Buffer.concat([OWNER_CP949, Buffer.from(MEMORY)])
        fs.writeFileSync(path.join(home, 'MEMORY.md'), broken)
        const NIGHTS = Array.from({ length: BOT_TIDY_FAILURE_LIMIT + 2 }, (_, i) => new Date(2027, 0, i + 1, 3, 0).getTime())
        const HOUR = 3_600_000
        let startedAt = Date.now()
        let shown = NIGHTS[0] - HOUR
        let asked = 0
        // each draft is another file, as a bot's is
        const h = realHarness(home, () => writeDraft(home, { ...DRAFT, add: [`2027-01-01 Night ${++asked}`] }), () => shown + Date.now() - startedAt)
        const at = async (time: number): Promise<void> => {
            shown = time
            startedAt = Date.now()
            await h.service.tick()
        }
        const settled = () => expect.poll(() => h.store.runs()[0]?.note ?? '', { timeout: 5_000 }).not.toContain('waiting for its draft')
        await at(shown)

        await at(NIGHTS[0] + 1_000)
        await settled()
        expect(h.store.runs()[0]).toMatchObject({ status: 'failed', trigger: 'scheduled', note: expect.stringMatching(/^draft refused: not_editable — MEMORY\.md is not plain UTF-8 text/) })
        for (const later of [60_000, HOUR, 20 * HOUR]) await at(NIGHTS[0] + later)
        expect(asked, 'not again before the next night').toBe(1)

        for (const night of NIGHTS.slice(1)) {
            await at(night + 1_000)
            await settled()
        }
        expect(asked, 'nor once it is switched off').toBe(BOT_TIDY_FAILURE_LIMIT)
        const stopped = h.service.get('Night')!
        expect(stopped.enabled).toBe(false)
        expect(stopped.problem).toContain('MEMORY.md is not plain UTF-8 text')
        expect(botMemoryView(home).lastRefusal).toMatchObject({ code: 'not_editable' })
        expect(fs.readFileSync(path.join(home, 'MEMORY.md')).equals(broken)).toBe(true)

        fs.writeFileSync(path.join(home, 'MEMORY.md'), `주인: 아침에 보고\n${MEMORY}`)
        h.service.update('Night', { enabled: true })
        await h.service.runNow('Night')
        await settled()
        expect(h.store.runs()[0]).toMatchObject({ status: 'started', note: expect.stringMatching(/^tidied: /) })
        expect(botMemoryView(home).lastRefusal).toBeNull()
    })

    test('review2 2 — a job removed while its run waits: a draft written after it is not applied', async () => {
        const home = makeBot()
        const h = realHarness(home)
        expect((await h.service.runNow('Night')).note).toContain('waiting for its draft')
        expect(h.service.remove('Night')).toBe(true)
        writeDraft(home, DRAFT)
        await pause(600)
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        expect(fs.existsSync(path.join(home, '.climanager/tidy/log.jsonl'))).toBe(false)
        expect(fs.existsSync(path.join(home, '.climanager/tidy/draft.json'))).toBe(true)
    })

    test('review2 2 — Autocron stopped, or the job changed, while a run waits: nothing applied, the run says why', async () => {
        for (const [how, note] of [['stop', 'Autocron stopped'], ['change', 'the job was changed']] as const) {
            const home = makeBot()
            const h = realHarness(home)
            const run = await h.service.runNow('Night')
            if (how === 'stop') h.service.stop()
            else h.service.update('Night', { name: 'Night two' })
            writeDraft(home, DRAFT)
            await expect.poll(() => h.store.runs().find((r) => r.id === run.id)?.note ?? '').toContain(note)
            await pause(300)
            expect(read(home, 'MEMORY.md')).toBe(MEMORY)
            expect(h.store.runs().find((r) => r.id === run.id)?.status).toBe('failed')
        }
    })

    test('review2 2 — a job removed while its draft is being applied: the apply, asked under the lock, writes nothing', async () => {
        const home = makeBot()
        const store = new CronStore(fakeStore())
        store.create({ name: 'Night', schedule: '0 3 * * *', mode: 'bot', bot: 'scout', task: 'tidy' }, 'app')
        let release!: () => void
        const gate = new Promise<void>((resolve) => (release = resolve))
        let applying = false
        const service = new CronService({
            store,
            openSession: async () => { throw new Error('never') },
            loops: () => ({ projects: [], sessions: [] }),
            typeIntoLoop: async () => 'gone',
            hasTerminal: () => false,
            attachedPty: () => 'pty',
            loopRefusal: async () => null,
            ensureMainWindow: async () => {},
            apiOn: () => true,
            notify: () => {},
            focusSession: () => true,
            timing: { tidyWaitMs: 2_000, tidyPollMs: 10, tidySettleMs: 0 },
            bots: {
                wake: async () => ({ status: 'typed', sessionId: 's-bot', promptSent: true }),
                exists: () => true,
                tidy: {
                    print: () => null,
                    state: (_n, since, before) => tidyRunState(home, since, before),
                    apply: async (_n, input) => {
                        applying = true
                        await gate
                        return tidyBotMemory(home, { ...input })
                    }
                }
            }
        })
        await service.runNow('Night')
        writeDraft(home, DRAFT)
        await expect.poll(() => applying).toBe(true)
        service.remove('Night')
        release()
        await pause(100)
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        expect(fs.existsSync(path.join(home, '.climanager/tidy/draft.json'))).toBe(true)
    })

    test('review2 3 — a draft there before the wake is not taken, even with a time after it', async () => {
        const home = makeBot()
        writeDraft(home, DRAFT)
        const future = new Date(Date.now() + 300)
        fs.utimesSync(path.join(home, '.climanager/tidy/draft.json'), future, future)
        const h = realHarness(home)
        const run = await h.service.runNow('Night')
        await expect.poll(() => h.store.runs().find((r) => r.id === run.id)?.note ?? '', { timeout: 5_000 }).toContain('no draft within')
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
    })

    test('review2 3 — a half-written draft that pauses is not taken; the whole one written after it is', async () => {
        const home = makeBot()
        const draftPath = path.join(home, '.climanager/tidy/draft.json')
        const whole = JSON.stringify(DRAFT)
        const h = realHarness(home, () => {
            fs.mkdirSync(path.dirname(draftPath), { recursive: true })
            fs.writeFileSync(draftPath, whole.slice(0, 40))
            setTimeout(() => fs.writeFileSync(draftPath, whole), 250)
        })
        const run = await h.service.runNow('Night')
        await expect.poll(() => h.store.runs().find((r) => r.id === run.id)?.note ?? '', { timeout: 5_000 }).toMatch(/^tidied: 12 → 11 lines/)
        expect(logLines(home).map((entry) => entry.kind)).toEqual(['apply'])
        expect(read(home, 'MEMORY.md')).not.toBe(MEMORY)
    })
})

test.describe('T601 docs ↔ code review', () => {
    test('review3 8 — a draft sent in the request has the draft file\'s cap too: past 256,000 bytes as JSON it is 400 bad_draft, logged', () => {
        const home = makeBot()
        const long = Array.from({ length: 300 }, (_, i) => `2026-12-17 ${String(i).padStart(4, '0')} ${'x'.repeat(980)}`)
        expect(Buffer.byteLength(JSON.stringify({ ...DRAFT, add: [], keep: [...DRAFT.keep, ...long] }))).toBeGreaterThan(256_000)
        expect(codeOf(() => tidyBotMemory(home, { draft: { ...DRAFT, keep: [...DRAFT.keep, ...long] }, now: NOW }))).toBe('400 bad_draft')
        expect(logLines(home)).toMatchObject([{ kind: 'refused', code: 'bad_draft' }])
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        expect(codeOf(() => tidyBotMemory(home, { draft: DRAFT, dry: true, now: NOW }))).toBe('ok')
    })

    test('review3 11 — the archive edited between undo\'s check and its write: 409 archive_changed, MEMORY.md and the edit both kept', () => {
        const home = makeBot()
        tidyBotMemory(home, { draft: DRAFT, now: NOW })
        const tidied = read(home, 'MEMORY.md')
        const edited = `${read(home, 'memory/archive.md')}- 2026-12-17 Filed by hand during the undo\n`
        const hook = { afterCheck: () => fs.writeFileSync(path.join(home, 'memory/archive.md'), edited) }
        expect(codeOf(() => undoBotMemoryTidy(home, NOW + 1, hook))).toBe('409 archive_changed')
        expect(read(home, 'MEMORY.md')).toBe(tidied)
        expect(read(home, 'memory/archive.md')).toBe(edited)
        expect(logLines(home).map((entry) => entry.kind)).toEqual(['apply'])
        expect(fs.readdirSync(home).filter((name) => name.startsWith('.tidy-'))).toEqual([])
        expect(fs.readdirSync(path.join(home, 'memory')).filter((name) => name.startsWith('.tidy-'))).toEqual([])
    })

    test('review3 12 — history/<id>.md and <id>.archive.md are checked before the first write: a file there is 409 tidy_id_taken, a link 409 not_plain', () => {
        const id = '20261217T030000Z-abc123'
        const outside = tempDir()
        const cases: Array<[string, (file: string) => void, string, boolean]> = [
            [`${id}.md`, (file) => fs.writeFileSync(file, 'someone else\'s'), '409 tidy_id_taken', false],
            [`${id}.md`, (file) => fs.symlinkSync(path.join(outside, 'target.md'), file), '409 not_plain', false],
            [`${id}.archive.md`, (file) => fs.writeFileSync(file, 'someone else\'s'), '409 tidy_id_taken', true]
        ]
        for (const [name, place, code, archiveThere] of cases) {
            const home = makeBot()
            if (archiveThere) {
                fs.mkdirSync(path.join(home, 'memory'))
                fs.writeFileSync(path.join(home, 'memory/archive.md'), '# Archive\n')
            }
            fs.mkdirSync(path.join(home, '.climanager/tidy/history'), { recursive: true })
            place(path.join(home, '.climanager/tidy/history', name))
            expect(codeOf(() => tidyBotMemory(home, { draft: DRAFT, now: NOW, id }))).toBe(code)
            expect(read(home, 'MEMORY.md')).toBe(MEMORY)
            expect(fs.readdirSync(path.join(home, '.climanager/tidy/history'))).toEqual([name])
            expect(fs.readdirSync(path.join(home, '.climanager/tidy/applied'))).toEqual([])
            expect(fs.existsSync(path.join(home, '.climanager/tidy/log.jsonl'))).toBe(false)
            expect(archiveThere ? read(home, 'memory/archive.md') : fs.existsSync(path.join(home, 'memory'))).toBe(archiveThere ? '# Archive\n' : false)
        }
        expect(fs.readdirSync(outside)).toEqual([])
        const home = makeBot()
        expect(tidyBotMemory(home, { draft: DRAFT, now: NOW, id }).id).toBe(id)
    })
})

test.describe('T601 last review', () => {
    /** Every file and folder under `root`, relative — to see that nothing appeared anywhere. */
    function tree(root: string): string[] {
        const out: string[] = []
        const walk = (dir: string, rel: string) => {
            for (const name of fs.readdirSync(dir).sort()) {
                const full = path.join(dir, name)
                out.push(path.join(rel, name))
                if (fs.lstatSync(full).isDirectory()) walk(full, path.join(rel, name))
            }
        }
        walk(root, '')
        return out
    }

    test('review4 2 — the archive edited right after undo moved MEMORY.md: 409 archive_changed, MEMORY.md back as the tidy-up left it, the edit kept', () => {
        const home = makeBot()
        tidyBotMemory(home, { draft: DRAFT, now: NOW })
        const tidied = read(home, 'MEMORY.md')
        const edited = `${read(home, 'memory/archive.md')}- 2026-12-17 Filed by hand as undo wrote\n`
        let movedTo = ''
        const hooks = {
            afterMemoryMoved: () => {
                movedTo = read(home, 'MEMORY.md')
                fs.writeFileSync(path.join(home, 'memory/archive.md'), edited)
            }
        }
        expect(codeOf(() => undoBotMemoryTidy(home, NOW + 1, hooks))).toBe('409 archive_changed')
        expect(movedTo).toBe(MEMORY)
        expect(read(home, 'MEMORY.md')).toBe(tidied)
        expect(read(home, 'memory/archive.md')).toBe(edited)
        expect(logLines(home).map((entry) => entry.kind)).toEqual(['apply'])
        expect(fs.readdirSync(home).filter((name) => name.startsWith('.tidy-'))).toEqual([])
        expect(fs.readdirSync(path.join(home, 'memory')).filter((name) => name.startsWith('.tidy-'))).toEqual([])
    })

    test('review4 3 — applied/<id>.json already there, or a link there: 409 tidy_id_taken / not_plain, the file and the link left as they were', () => {
        const id = '20261217T030000Z-def456'
        const outside = tempDir()
        const home = makeBot()
        const applied = path.join(home, '.climanager/tidy/applied')
        fs.mkdirSync(applied, { recursive: true })
        fs.writeFileSync(path.join(applied, `${id}.json`), 'someone else\'s\n')
        expect(codeOf(() => tidyBotMemory(home, { draft: DRAFT, now: NOW, id }))).toBe('409 tidy_id_taken')
        expect(read(home, `.climanager/tidy/applied/${id}.json`)).toBe('someone else\'s\n')
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        expect(fs.readdirSync(path.join(home, '.climanager/tidy/history'))).toEqual([])

        fs.rmSync(path.join(applied, `${id}.json`))
        const target = path.join(outside, 'target.json')
        fs.writeFileSync(target, 'outside\n')
        fs.symlinkSync(target, path.join(applied, `${id}.json`))
        expect(codeOf(() => tidyBotMemory(home, { draft: DRAFT, now: NOW, id }))).toBe('409 not_plain')
        expect(fs.readlinkSync(path.join(applied, `${id}.json`))).toBe(target)
        expect(fs.readFileSync(target, 'utf-8')).toBe('outside\n')
        expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        expect(fs.existsSync(path.join(home, 'memory'))).toBe(false)
        expect(fs.existsSync(path.join(home, '.climanager/tidy/log.jsonl'))).toBe(false)
    })

    test('review4 4 — an id with a path in it (../x, a/b, a\\b, a∕b, a／b, a⧸b) is refused before anything is written, inside the home or out', () => {
        const parent = tempDir()
        const made = createBotHome(parent, { name: 'scout', soul: 'I scout.' })
        if (!made.ok) throw new Error(made.message)
        const home = made.home
        fs.writeFileSync(path.join(home, 'MEMORY.md'), MEMORY)
        const before = tree(parent)
        for (const id of ['../x', '../../x', 'a/b', 'a\\b', 'a∕b', 'a／b', 'a⧸b', '20261217T030000Z-abc123/../../x', '20261217T030000Z-abc12∕']) {
            expect(codeOf(() => tidyBotMemory(home, { draft: DRAFT, now: NOW, id })), id).toBe('400 bad_request')
            const lockFolders = [path.join('scout', '.climanager'), path.join('scout', '.climanager', 'tidy')]
            expect(tree(parent).filter((entry) => !before.includes(entry) && !lockFolders.includes(entry))).toEqual([])
            expect(read(home, 'MEMORY.md')).toBe(MEMORY)
        }
        expect(fs.existsSync(path.join(home, 'memory'))).toBe(false)
        expect(fs.existsSync(path.join(home, '.climanager/tidy/history'))).toBe(false)
        expect(fs.existsSync(path.join(home, '.climanager/tidy/applied'))).toBe(false)
    })
})

test.describe('T601 a file that is not UTF-8', () => {
    const bytes = (home: string, rel: string): Buffer => fs.readFileSync(path.join(home, rel))
    /** Every file of the home but the tidy log, with what is in it. */
    const all = (home: string): Record<string, string> =>
        Object.fromEntries((fs.readdirSync(home, { recursive: true }) as string[]).filter((rel) => fs.statSync(path.join(home, rel)).isFile() && !rel.endsWith('log.jsonl')).map((rel) => [rel, bytes(home, rel).toString('hex')]))

    test('MEMORY.md with a line that is not: no tidy-up, dry or not, and nothing but the refusal is written; saved as UTF-8 it goes', () => {
        const home = makeBot()
        fs.writeFileSync(path.join(home, 'MEMORY.md'), Buffer.concat([OWNER_CP949, Buffer.from(MEMORY)]))
        writeDraft(home, DRAFT)
        const before = all(home)
        expect(codeOf(() => tidyBotMemory(home, { dry: true, now: NOW }))).toBe('409 not_editable')
        expect(fs.existsSync(path.join(home, '.climanager/tidy/log.jsonl'))).toBe(false)
        expect(codeOf(() => tidyBotMemory(home, { now: NOW }))).toBe('409 not_editable')
        expect(codeOf(() => tidyBotMemory(home, { draft: DRAFT, now: NOW }))).toBe('409 not_editable')
        expect(all(home), 'the draft is still there too').toEqual(before)
        expect(logLines(home).map((line) => [line.kind, line.code])).toEqual([['refused', 'not_editable'], ['refused', 'not_editable']])
        expect(botMemoryView(home)).toMatchObject({ canUndo: false, tidiedAt: null, lastRefusal: { code: 'not_editable' } })
        expect(botTidyRequest(home), 'the bot is not to write it again itself').toContain('the bot leaves it as it is')

        const utf8 = `주인: 아침에 보고\n${MEMORY}`
        fs.writeFileSync(path.join(home, 'MEMORY.md'), utf8)
        expect(tidyBotMemory(home, { now: NOW }).applied).toBe(true)
        undoBotMemoryTidy(home)
        expect(read(home, 'MEMORY.md')).toBe(utf8)
    })

    test('memory/archive.md that is not: a tidy-up that would add to it is refused, one that takes nothing out is not; nor is it rewritten by Undo', () => {
        const home = makeBot()
        fs.mkdirSync(path.join(home, 'memory'))
        fs.writeFileSync(path.join(home, 'memory/archive.md'), OWNER_CP949)
        const before = all(home)
        for (const dry of [true, false]) expect(codeOf(() => tidyBotMemory(home, { draft: DRAFT, dry, now: NOW }))).toBe('409 not_editable')
        expect(all(home)).toEqual(before)
        const keep = MEMORY.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2))
        expect(tidyBotMemory(home, { draft: { keep, retire: [], merge: [], add: DRAFT.add }, now: NOW }).applied).toBe(true)
        expect(bytes(home, 'memory/archive.md').equals(OWNER_CP949)).toBe(true)

        const later = makeBot()
        tidyBotMemory(later, { draft: DRAFT, now: NOW })
        fs.appendFileSync(path.join(later, 'memory/archive.md'), OWNER_CP949)
        const tidied = all(later)
        expect(codeOf(() => undoBotMemoryTidy(later))).toBe('409 not_editable')
        expect(all(later)).toEqual(tidied)
    })

    test('a character put back by hand is a change, though both read as the same text: Undo, and a tidy-up under way, leave it', () => {
        const broken = `He lives in \uFFFD\n${MEMORY}`
        const putBack = (home: string): Buffer => {
            const file = path.join(home, 'MEMORY.md')
            const now = fs.readFileSync(file)
            const at = now.indexOf('\uFFFD')
            const mended = Buffer.concat([now.subarray(0, at), Buffer.from([0xb0]), now.subarray(at + 3)])
            expect(mended.toString('utf-8')).toBe(now.toString('utf-8'))
            fs.writeFileSync(file, mended)
            return mended
        }
        const home = makeBot(broken)
        tidyBotMemory(home, { draft: DRAFT, now: NOW })
        expect(botMemoryView(home).canUndo).toBe(true)
        const mended = putBack(home)
        expect(botMemoryView(home)).toMatchObject({ canUndo: false, changedSinceTidy: true })
        expect(codeOf(() => undoBotMemoryTidy(home))).toBe('409 memory_changed')
        expect(bytes(home, 'MEMORY.md').equals(mended)).toBe(true)

        const during = makeBot(broken)
        let kept: Buffer = Buffer.alloc(0)
        expect(codeOf(() => tidyBotMemory(during, { draft: DRAFT, now: NOW, afterCheck: () => { kept = putBack(during) } }))).toBe('409 memory_changed')
        expect(bytes(during, 'MEMORY.md').equals(kept)).toBe(true)
    })
})
