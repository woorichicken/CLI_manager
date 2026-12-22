import { test, expect } from '@playwright/test'
import { remoteStartCommand } from '../../src/main/remoteResume'
import type { RemoteTarget } from '../../src/shared/remoteSession'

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
})
