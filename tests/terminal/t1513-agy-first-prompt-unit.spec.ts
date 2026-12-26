import { expect, test } from '@playwright/test'
import { AgySessionSync, isInteractiveAgy } from '../../src/main/AgySessionSync'
import fs from 'fs'
import os from 'os'
import path from 'path'

/** T1513 — a word of agy's first prompt is not its subcommand: the conversation is found all the same. */

test('only the first plain word is a subcommand', () => {
    for (const args of ['agy fix the update command', 'agy --model m list the plugins', 'agy --agent update', 'agy -i update the docs', 'agy --conversation 1 ask for help with mcp']) expect(isInteractiveAgy(args), args).toBe(true)
    for (const args of ['agy update', 'agy --model m mcp list', 'agy plugin install x', 'node /b/agy models', 'agy -p fix it', 'agy --print=x', 'agy --help', 'agy fix it --print']) expect(isInteractiveAgy(args), args).toBe(false)
})

test('its conversation is linked, with its options', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1513-'))
    const id = '00000000-0000-4000-8000-000000001513'
    try {
        fs.mkdirSync(path.join(dir, 'presence'))
        const lock = path.join(fs.realpathSync(dir), 'presence', `${id}.lock`)
        const found: unknown[] = []
        await new AgySessionSync({
            dataDir: () => dir,
            ptyPids: () => new Map([[10, 's']]),
            processes: async () => [{ pid: 10, ppid: 1, args: '-zsh' }, { pid: 11, ppid: 10, args: 'agy --effort high fix the update command' }],
            openFiles: async () => [lock],
            onConversation: (...args) => found.push(args)
        }).tick()
        expect(found).toEqual([['s', id, 'agy --effort high']])
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
