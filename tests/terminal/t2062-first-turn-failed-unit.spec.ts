import { expect, test, type TestInfo } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { TranscriptReader, claudeProjectSlug } from '../../src/main/TranscriptReader'
import { ApiErrorTails } from '../../src/main/transcript/apiError'
import type { SessionScreenStatus } from '../../src/shared/types'

const id = '20622062-0000-4000-8000-000000000001'
const authError = 'Invalid API key · Fix external API key'
const index = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
const cacheCode = /^const apiErrorMisses = [\s\S]*?(?=^const apiErrorReader =)/m.exec(index)?.[0]
const readerCode = /^const lastTurnApiError = [\s\S]*?(?=^const sizeHandover =)/m.exec(index)?.[0]
if (!cacheCode || !readerCode) throw new Error('Could not find the API-error status reader in index.ts')
const production = ts.transpileModule(cacheCode + readerCode, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

function setup(info: TestInfo, storage: 'default' | 'shared' | 'separate' = 'default') {
    const root = info.outputPath('isolated')
    const cwd = path.join(root, 'work')
    const baseHome = path.join(root, 'claude')
    const configHome = storage === 'default' ? baseHome : path.join(root, 'alternate')
    const defaultProjects = path.join(baseHome, 'projects')
    fs.mkdirSync(defaultProjects, { recursive: true })
    if (storage === 'shared') {
        fs.mkdirSync(configHome)
        fs.symlinkSync(defaultProjects, path.join(configHome, 'projects'), 'dir')
    }
    const project = path.join(configHome, 'projects', claudeProjectSlug(cwd))
    fs.mkdirSync(project, { recursive: true })
    const file = path.join(project, id + '.jsonl')
    let clock = 10_000
    let outputAt = 0
    let outputCount = 0
    let searches = 0
    let directChecks = 0
    let answer: ((processGroup: string | null) => void) | undefined
    const now = () => clock
    const reader = new TranscriptReader({ claudeConfigDir: () => configHome, codexHome: () => path.join(root, 'codex') })
    const errorReader = new Function('claudeSessionFor', 'apiErrorReader', 'apiErrorTails', 'terminalManager', 'terminalMirror', 'Date',
        production + '\nreturn lastTurnApiError')(
        () => ({ cliSessionId: id, cwd }),
        {
            locate: (...args: Parameters<TranscriptReader['locate']>) => {
                searches++
                return reader.locate(...args)
            },
            claudeFileAt: (...args: Parameters<TranscriptReader['claudeFileAt']>) => {
                directChecks++
                return reader.claudeFileAt(...args)
            }
        },
        new ApiErrorTails(),
        { foregroundProgram: () => new Promise<string | null>(resolve => { answer = resolve }) },
        { outputCount: () => outputCount }, { now }
    ) as (session: string) => string | null
    const status: SessionScreenStatus[] = []
    const poller = new SessionScreenStatusPoller({
        mirror: {
            ids: () => [id], hasExited: () => false, lastOutputAt: () => outputAt,
            screenStatus: () => ({ busy: false, question: null })
        },
        hookStatus: () => null,
        lastTurnError: errorReader,
        publish: (message) => {
            status.push(...message.changes)
        },
        now
    })
    return {
        status,
        get searches() { return searches },
        get directChecks() { return directChecks },
        tick(ms = 1_000, output = false) {
            clock += ms
            if (output) {
                outputAt = clock
                outputCount++
            }
            return poller.tick()
        },
        fail(outsideProject = false) {
            const target = outsideProject ? path.join(configHome, 'projects', 'old-project', path.basename(file)) : file
            fs.mkdirSync(path.dirname(target), { recursive: true })
            fs.appendFileSync(target, JSON.stringify({
                type: 'assistant',
                isApiErrorMessage: true,
                message: { model: '<synthetic>', content: [{ type: 'text', text: authError }] }
            }) + '\n')
        },
        async resolveForeground(processGroup: string | null) { answer?.(processGroup); await Promise.resolve() },
        observed: () => status.map(row => row.state)
    }
}

for (const storage of ['default', 'shared', 'separate'] as const) {
    test(`T2062 a first failure between polls is shown without a project scan in ${storage} storage`, async ({}, info) => {
        const t = setup(info, storage)
        t.tick()
        t.fail()
        t.tick(0, true)
        const lookups = [t.searches, t.directChecks]
        await t.resolveForeground('123')
        t.tick()
        expect(t.observed()).toEqual(['error'])
        expect(t.status.at(-1)?.error).toBe(authError)
        expect(lookups).toEqual([1, 1])
    })
}

test('T2062 changing output keeps the normal full-search interval', ({}, info) => {
    const t = setup(info, 'shared')
    t.tick()
    for (let i = 0; i < 60; i++) {
        t.tick(1_000, true)
        t.tick(0)
    }
    expect([t.searches, t.directChecks]).toEqual([3, 58])
    expect(t.observed()).toEqual([])
})

test('T2062 a transcript outside the direct project is found on the next full search', async ({}, info) => {
    const t = setup(info, 'separate')
    t.tick()
    t.fail(true)
    for (let i = 0; i < 29; i++) t.tick(1_000, true)
    expect(t.observed()).toEqual([])
    t.tick(1_000, true)
    await t.resolveForeground('123')
    t.tick()
    expect(t.observed()).toEqual(['error'])
})

test('T2062 a name that is no conversation id opens no file, as in the full search', ({}, info) => {
    const home = info.outputPath('claude')
    const cwd = info.outputPath('cwd')
    const project = path.join(home, 'projects', claudeProjectSlug(cwd))
    fs.mkdirSync(project, { recursive: true })
    for (const name of [id, 'notes']) fs.writeFileSync(path.join(project, name + '.jsonl'), '')
    const reader = new TranscriptReader({ claudeConfigDir: () => home, codexHome: () => info.outputPath('codex') })
    expect([id, 'notes', '../' + path.basename(project) + '/notes'].map((name) => reader.claudeFileAt(name, cwd) !== undefined)).toEqual([true, false, false])
})

test('T2062 the error of a closed tab is not shown on another account’s tab with the same conversation id', async ({}, info) => {
    const a = 'healthy'
    const b = 'other'
    const cwd = info.outputPath('cwd')
    const homes = new Map([[a, info.outputPath('healthy')], [b, info.outputPath('other')]])
    const output = new Map([[a, 0], [b, 0]])
    const sessions = new Set([b])
    let clock = 10_000
    function write(terminal: string, entry: object) {
        const project = path.join(homes.get(terminal)!, 'projects', claudeProjectSlug(cwd))
        fs.mkdirSync(project, { recursive: true })
        fs.writeFileSync(path.join(project, id + '.jsonl'), JSON.stringify(entry) + '\n')
    }
    const reader = new TranscriptReader({ claudeConfigDir: key => homes.get(key!)!, codexHome: () => info.outputPath('codex') })
    const lastError = new Function('claudeSessionFor', 'apiErrorReader', 'apiErrorTails', 'terminalManager', 'terminalMirror', 'Date',
        production + '\nreturn lastTurnApiError')(
        (terminal: string) => sessions.has(terminal) ? { cliSessionId: id, cwd } : undefined,
        reader, new ApiErrorTails(),
        { foregroundProgram: async () => '123' },
        { outputCount: (terminal: string) => output.get(terminal) }, { now: () => clock }
    ) as (terminal: string) => string | null
    expect(lastError(b)).toBeNull()
    clock += 1000
    write(b, { type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text: authError }] } })
    output.set(b, 1)
    lastError(b)
    await Promise.resolve()
    sessions.delete(b)
    sessions.add(a)
    write(a, { type: 'assistant', message: { content: [{ type: 'text', text: 'Finished' }] } })
    clock += 30_000
    lastError(a)
    await Promise.resolve()
    expect(lastError(a)).toBeNull()
})
