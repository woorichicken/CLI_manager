import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { tidyBotMemory } from '../../src/main/botMemory'
import { createBotHome } from '../../src/main/botHomes'
import { ControlApiError } from '../../src/main/ControlApiService'

/**
 * T611 — a tidy-up refused for a secret does not hand the secret back (B-2 case tests, 2026-12-17; bots PR 5).
 * Found driving `clim bot tidy apply`: the refusal's `lines` carried the draft's key line word for word, so the API,
 * MCP and clim printed the key the check had just refused to write. The lines are masked as every other line the
 * app shows; the refusal code, the message and «nothing written» stay.
 */

const NOW = Date.parse('2026-12-17T10:00:00Z')

test.describe('T611 bot tidy secret refusal', () => {
    const dirs: string[] = []
    test.afterAll(() => {
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('a secret refusal names the line without its key; MEMORY.md and the log keep no key', () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t611-')))
        dirs.push(root)
        expect(createBotHome(root, { name: 'ops' })).toMatchObject({ ok: true })
        const home = path.join(root, 'ops')
        const dated = Array.from({ length: 10 }, (_, i) => `2026-12-0${i % 9 + 1} Fact number ${i + 1}`)
        const memory = `# Memory\n\n${dated.map((line) => `- ${line}`).join('\n')}\n`
        fs.writeFileSync(path.join(home, 'MEMORY.md'), memory)
        const key = 'ghp_' + 'A1b2C3d4E5'.repeat(4)

        let thrown: unknown
        try {
            tidyBotMemory(home, { draft: { keep: dated, add: [`2026-12-17 Portal token is ${key}`] }, now: NOW })
        } catch (error) {
            thrown = error
        }
        expect(thrown).toBeInstanceOf(ControlApiError)
        const error = thrown as ControlApiError
        expect(error.code).toBe('secret')
        const lines = (error.details?.lines ?? []) as string[]
        expect(lines).toHaveLength(1)
        expect(lines[0]).toContain('Portal token is')
        expect(lines[0]).not.toContain(key)
        expect(JSON.stringify(error.details)).not.toContain(key)

        expect(fs.readFileSync(path.join(home, 'MEMORY.md'), 'utf-8')).toBe(memory)
        const log = fs.readFileSync(path.join(home, '.climanager', 'tidy', 'log.jsonl'), 'utf-8')
        expect(log).toContain('"code":"secret"')
        expect(log).not.toContain(key)
    })

    test('a broken draft whose field name is a key: the bad_draft message is masked in the answer and the log', () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t611-')))
        dirs.push(root)
        expect(createBotHome(root, { name: 'ops' })).toMatchObject({ ok: true })
        const home = path.join(root, 'ops')
        fs.writeFileSync(path.join(home, 'MEMORY.md'), '# Memory\n\n- 2026-12-01 One fact\n')
        const key = 'ghp_' + 'Z9y8X7w6V5'.repeat(4)
        let thrown: unknown
        try {
            tidyBotMemory(home, { draft: { keep: ['2026-12-01 One fact'], [key]: [] }, now: NOW })
        } catch (error) {
            thrown = error
        }
        expect(thrown).toBeInstanceOf(ControlApiError)
        const error = thrown as ControlApiError
        expect(error.code).toBe('bad_draft')
        expect(error.message).toContain('fields it should not')
        expect(error.message).not.toContain(key)
        expect(JSON.stringify(error.details ?? {})).not.toContain(key)
        const log = fs.readFileSync(path.join(home, '.climanager', 'tidy', 'log.jsonl'), 'utf-8')
        expect(log).toContain('"code":"bad_draft"')
        expect(log).not.toContain(key)
    })
})
