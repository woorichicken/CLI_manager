import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { botMemoryView, tidyBotMemory, undoBotMemoryTidy } from '../../src/main/botMemory'
import { createBotHome } from '../../src/main/botHomes'
import { EventEmitter } from 'events'
import { BotService, type BotServiceDeps } from '../../src/main/BotService'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { CronService, type CronServiceDeps } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import { BOT_TIDY_FAILURE_LIMIT, BOT_TIDY_READD_MS, botTidyPrompt } from '../../src/shared/botMemoryTidy'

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
        expect(entry).toMatchObject({ kind: 'apply', id, at: NOW, kept: 7, merged: 2, added: 2, linesBefore: 12, linesAfter: 11, history: `.climanager/tidy/history/${id}.md` })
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

    test(`a tidy run wakes the bot with the tidy prompt; ${BOT_TIDY_FAILURE_LIMIT} failed runs in a row switch the job off, with why`, async () => {
        const store = new CronStore(fakeStore())
        const made = store.create({ name: 'Night', schedule: '0 3 * * *', mode: 'bot', bot: 'scout', task: 'tidy' }, 'app')
        if (!made.ok) throw new Error(made.message)
        const woken: string[] = []
        let fail = false
        const notes: string[] = []
        const deps: CronServiceDeps = {
            store,
            openSession: async () => { throw new Error('never') },
            loops: () => ({ projects: [], sessions: [] }),
            typeIntoLoop: async () => 'gone',
            hasTerminal: () => false,
            loopRefusal: async () => null,
            ensureMainWindow: async () => {},
            apiOn: () => true,
            notify: (title) => void notes.push(title),
            focusSession: () => true,
            bots: {
                wake: async (name, prompt) => {
                    woken.push(`${name}:${prompt}`)
                    if (fail) throw new ControlApiError(409, 'awaiting_input', 'The screen shows a question or menu.')
                    return { status: 'typed', sessionId: 's-bot', promptSent: true }
                },
                exists: (name) => name === 'scout'
            }
        }
        const service = new CronService(deps)
        expect(await service.runNow('Night')).toMatchObject({ status: 'started' })
        expect(woken).toEqual([`scout:${botTidyPrompt('scout')}`])

        fail = true
        for (let i = 0; i < BOT_TIDY_FAILURE_LIMIT - 1; i++) await service.runNow('Night')
        expect(store.get('Night')!.enabled).toBe(true)
        await service.runNow('Night')
        const stopped = service.get('Night')!
        expect(stopped.enabled).toBe(false)
        expect(stopped.problem).toContain(`switched off after ${BOT_TIDY_FAILURE_LIMIT} failed runs in a row`)
        expect(stopped.problem).toContain('question')
        expect(notes).toContain('Autocron switched off: Night')
        const resumed = service.update('Night', { enabled: true })
        expect(resumed.ok && resumed.cron.problem).toBeUndefined()
        expect(store.get('Night')!.stoppedReason).toBeUndefined()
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
