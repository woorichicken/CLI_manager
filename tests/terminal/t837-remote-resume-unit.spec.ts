import { test, expect } from '@playwright/test'
import * as remoteResume from '../../src/main/remoteResume'
import type { RemoteTarget } from '../../src/shared/remoteSession'

const { remoteStartCommand } = remoteResume

/** T837 — fb-1222: what is typed into the new shell of a session whose Mac's terminal host restarted. */
const ID = '83783783-0000-0000-0000-000000000001'
const on = (command: string | undefined, conversation?: RemoteTarget['conversation']): RemoteTarget => ({ host: 'mini', via: 'daemon', ...(command ? { command } : {}), ...(conversation ? { conversation } : {}) })

test.describe('T837 the start command of a remote session', () => {
    test('nothing to go on with: the command it was opened with', () => {
        expect(remoteStartCommand(on('claude --model haiku'), false)).toBe('claude --model haiku')
        expect(remoteStartCommand(on(undefined), false)).toBeUndefined()
        expect(remoteStartCommand(on('claude', { agent: 'claude', id: ID }), false), 'opened, never written to').toBe('claude')
    })

    test('a conversation goes on, with the options it had', () => {
        expect(remoteStartCommand(on('claude --model haiku', { agent: 'claude', id: ID }), true)).toBe(`claude --model haiku --resume ${ID}`)
        expect(remoteStartCommand(on('codex --full-auto', { agent: 'codex', id: ID }), true)).toBe(`codex --full-auto resume ${ID}`)
        expect(remoteStartCommand(on('agy --model x', { agent: 'agy', id: ID }), true)).toBe(`agy --model x --conversation ${ID}`)
    })

    test('an alias only the other Mac knows is kept', () => {
        expect(remoteStartCommand(on('cldy', { agent: 'claude', id: ID }), true)).toBe(`cldy --resume ${ID}`)
    })

    test('an agent typed by hand in a plain shell, and a first prompt that must not run again', () => {
        expect(remoteStartCommand(on(undefined, { agent: 'claude', id: ID }), true)).toBe(`claude --resume ${ID}`)
        expect(remoteStartCommand(on('claude "fix the login"', { agent: 'claude', id: ID }), true)).toBe(`claude --resume ${ID}`)
    })

    test('an id that is not one is never typed', () => {
        expect(remoteStartCommand(on('claude', { agent: 'claude', id: '$(rm -rf x)' }), true)).toBe('claude')
        expect(remoteStartCommand(on('opencode', { agent: 'opencode', id: 'x; ls' }), true)).toBe('opencode')
    })

    test('the conversation\'s agent opens it, whichever the command starts', () => {
        expect(remoteStartCommand(on('codex --full-auto', { agent: 'claude', id: ID }), true)).toBe(`claude --resume ${ID}`)
        expect(remoteStartCommand(on('claude --model haiku', { agent: 'codex', id: ID }), true)).toBe(`codex resume ${ID}`)
        expect(remoteStartCommand(on('agy --model x', { agent: 'claude', id: ID }), true)).toBe(`claude --resume ${ID}`)
        expect(remoteStartCommand(on('opencode', { agent: 'codex', id: ID }), true)).toBe(`codex resume ${ID}`)
        expect(remoteStartCommand(on('claude', { agent: 'agy', id: ID }), true)).toBe(`agy --conversation ${ID}`)
        const alias = (name: string): string | undefined => (name === 'cx' ? 'codex --full-auto' : undefined)
        expect(remoteStartCommand(on('cx', { agent: 'claude', id: ID }), true, alias), 'an alias this Mac knows').toBe(`claude --resume ${ID}`)
    })

    test('the environment of the command stays, whatever it started with', () => {
        const claude = { agent: 'claude', id: ID } as const
        expect(remoteStartCommand(on('CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude --continue', claude), true)).toBe(`CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude --resume ${ID}`)
        expect(remoteStartCommand(on('CLAUDE_CONFIG_DIR=~/w claude --model haiku', claude), true)).toBe(`CLAUDE_CONFIG_DIR=~/w claude --model haiku --resume ${ID}`)
        expect(remoteStartCommand(on('env A=1 B=2 claude -c', claude), true)).toBe(`env A=1 B=2 claude --resume ${ID}`)
        expect(remoteStartCommand(on('export CLAUDE_CONFIG_DIR=~/w; claude --continue', claude), true)).toBe(`export CLAUDE_CONFIG_DIR=~/w; claude --resume ${ID}`)
        expect(remoteStartCommand(on('A=1 cldy', claude), true)).toBe(`A=1 cldy --resume ${ID}`)
        expect(remoteStartCommand(on('CODEX_HOME=~/w codex resume --last', { agent: 'codex', id: ID }), true)).toBe(`CODEX_HOME=~/w codex resume ${ID}`)
        expect(remoteStartCommand(on('A=1 agy --model x', { agent: 'agy', id: ID }), true)).toBe(`A=1 agy --model x --conversation ${ID}`)
    })

    test('what ran before the agent is not run again unless it only sets up the shell', () => {
        expect(remoteStartCommand(on('make deploy && A=1 claude --continue', { agent: 'claude', id: ID }), true)).toBe(`A=1 claude --resume ${ID}`)
    })
})

test.describe('T837 when that command may be typed', () => {
    test('without looking: only the person\'s own command that names no conversation, and nothing found since', () => {
        const { launchStep } = remoteResume
        const none = undefined
        expect(launchStep({ command: 'claude --model haiku', conversation: none }, 'claude --model haiku', none)).toBe('type')
        expect(launchStep({ command: 'codex -c model=x', conversation: none }, 'codex -c model=x', none)).toBe('type')
        expect(launchStep({ command: 'claude', conversation: 'claude:A' }, 'claude', 'claude:A'), 'saved, never written to').toBe('type')
        expect(launchStep({ command: `claude --resume ${ID}`, conversation: 'claude:A' }, 'claude', 'claude:A')).toBe('look')
        for (const named of [`claude --resume ${ID}`, 'claude --continue', 'claude -c', 'cldy -r', `codex resume ${ID}`, 'codex resume --last', `agy --conversation ${ID}`, 'opencode --session ses_abc123']) {
            expect(launchStep({ command: named, conversation: none }, named, none), named).toBe('look')
        }
        expect(launchStep({ command: `claude --resume ${ID}`, conversation: 'claude:A' }, `claude --resume ${ID}`, 'claude:B')).toBe('nothing')
        expect(launchStep({ command: 'claude', conversation: none }, 'claude', 'claude:B')).toBe('nothing')
    })

    type Step = { free?: boolean | null; output?: true; mark?: string | null }
    /** One step per look; the last one repeats. */
    async function typed(steps: Step[]): Promise<{ typed: boolean; looks: number }> {
        let look = -1
        let outputs = 0
        let mark: string | null = 'pty 0 claude:A'
        const now = (): Step => steps[Math.min(look, steps.length - 1)]
        const done = await remoteResume.shellTakesCommand({
            mark: () => mark,
            outputs: () => outputs,
            shellInFront: async () => now().free ?? null,
            wait: async () => {
                look++
                if (now().output) outputs++
                if (now().mark !== undefined) mark = now().mark!
            }
        })
        return { typed: done, looks: look + 1 }
    }

    test('a shell alone in front, quiet for two looks', async () => {
        expect(await typed([{ free: true }])).toEqual({ typed: true, looks: 2 })
    })

    test('a login profile that opens a program: waited for, never typed into', async () => {
        expect((await typed([{ free: true }, { free: false }])).typed).toBe(false)
        expect(await typed([{ free: false }, { free: false }, { free: true }])).toEqual({ typed: true, looks: 4 })
    })

    test('the person opened another conversation, typed something, or the shell is another one', async () => {
        expect((await typed([{ free: true }, { free: true, mark: 'pty 0 claude:B' }])).typed).toBe(false)
        expect((await typed([{ free: true }, { free: true, mark: 'pty 1 claude:A' }])).typed).toBe(false)
        expect((await typed([{ free: true }, { free: true, mark: null }])).typed).toBe(false)
    })

    test('a shell still printing, and a host that cannot be asked', async () => {
        expect((await typed([{ free: true, output: true }])).typed).toBe(false)
        expect((await typed([{ free: null }])).typed).toBe(false)
    })
})
