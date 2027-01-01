import { expect, test } from '@playwright/test'
import { spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ClaudeSessionSync, type ProcessRow } from '../../src/main/ClaudeSessionSync'

const HOUR = 3_600_000

let root: string
test.beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 't2192-')) })
test.afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

test.describe('T2192 the conversation file a Claude left', () => {
    const SHELL = 50
    const START = 1_800_000_000_000
    const row = (argv: string, startedAt?: number, ppid = SHELL): ProcessRow => ({ ppid, argv, ...(startedAt === undefined ? {} : { startedAt }) })

    function following(home = root) {
        const told: string[] = []
        const table = new Map<number, ProcessRow>([[SHELL, row('-zsh', START - HOUR, 1)]])
        fs.mkdirSync(path.join(home, 'sessions'), { recursive: true })
        const start = (): ClaudeSessionSync => new ClaudeSessionSync({
            configDir: () => home, ptyPids: () => new Map([[SHELL, 'terminal']]),
            onConversation: (_terminal, id) => { told.push(id) }, processes: async () => new Map(table), homesOf: async () => new Map()
        })
        let writes = 0
        const register = (sessionId: string, startedAt?: unknown): void => {
            const file = path.join(home, 'sessions', `${process.pid}.json`)
            fs.writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId, startedAt, kind: 'interactive', entrypoint: 'cli' }))
            fs.utimesSync(file, new Date(), new Date(1e12 + ++writes * 1000))
        }
        return { told, start, register, runs: (program: ProcessRow) => table.set(process.pid, program) }
    }

    test('is not the conversation of another program that has its pid now, also after the app starts again', async () => {
        const claude = following()
        claude.register('left', START)
        claude.runs(row('make all', START + 60_000))
        for (let i = 0; i < 2; i++) {
            const sync = claude.start()
            await sync.tick()
            await sync.tick()
            expect(sync.conversationOf('terminal')).toBeNull()
        }
        expect(claude.told).toEqual([])
    })

    test('gives way to the Claude that starts in that terminal next', async () => {
        const claude = following()
        claude.register('left', START)
        claude.runs(row('make all', START + 60_000))
        const sync = claude.start()
        await sync.tick()
        claude.runs(row('claude', START + 120_000))
        claude.register('new', START + 121_000)
        await sync.tick()
        expect([claude.told, sync.conversationOf('terminal')]).toEqual([['new'], 'new'])
    })

    for (const [what, program, startedAt] of [
        ['a Claude', row('claude', START), START + 500],
        ['a Claude whose clock went back as it started', row('claude', START + HOUR), START],
        ['a program of another name that wrote it', row('/opt/tools/cc-wrapper', START), START + 500],
        ['a program of another name whose clock went forward as it started', row('/opt/tools/cc-wrapper', START), START + HOUR],
        ['a program whose start `ps` does not tell', row('/opt/tools/cc-wrapper'), START],
        ['a program that did not note its start', row('/opt/tools/cc-wrapper', START), undefined]
    ] as const) {
        test(`is the conversation of ${what}`, async () => {
            const claude = following()
            claude.runs(program)
            claude.register('its own', startedAt)
            const sync = claude.start()
            await sync.tick()
            expect([claude.told, sync.conversationOf('terminal')]).toEqual([['its own'], 'its own'])
        })
    }

    test('is told apart by the real process table', async () => {
        const program = spawn('/bin/sh', ['-c', `/bin/sleep 60 & echo $! > "${root}/pid"; wait`], { stdio: 'ignore', detached: true })
        try {
            const pidFile = path.join(root, 'pid')
            await expect.poll(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8')).toMatch(/\d+\n/)
            const pid = Number(fs.readFileSync(pidFile, 'utf8'))
            fs.mkdirSync(path.join(root, 'sessions'))
            const told: string[] = []
            const sync = new ClaudeSessionSync({ configDir: () => root, ptyPids: () => new Map([[program.pid!, 'terminal']]), onConversation: (_terminal, id) => { told.push(id) } })
            for (const [index, [id, startedAt]] of ([['left', Date.now() - HOUR], ['its own', Date.now()]] as const).entries()) {
                const file = path.join(root, 'sessions', `${pid}.json`)
                fs.writeFileSync(file, JSON.stringify({ pid, sessionId: id, startedAt, kind: 'interactive' }))
                fs.utimesSync(file, new Date(), new Date(1e12 + index * 1000))
                await sync.tick()
            }
            expect(told).toEqual(['its own'])
        } finally {
            process.kill(-program.pid!, 'SIGKILL')
        }
    })
})
