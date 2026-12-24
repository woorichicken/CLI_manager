import { test, expect } from '@playwright/test'
import { forkBaseCommand, forkCommand, withPermissionMode } from '../../src/main/chatFork'

/**
 * T1495 — a reply thread starts in the mode its parent is in now, however the parent's start command hides another one.
 * Claude Code lets `--dangerously-skip-permissions` win over `--permission-mode`, so it must not be left in any alias.
 */

const ID = '00000000-0000-4000-8000-000000001495'
const WHOLE = `--resume ${ID} --fork-session`

const ALIASES = new Map([
    ['cldy', 'claude --dangerously-skip-permissions'],
    ['work', 'cldy --model opus'],
    ['deep', 'REGION=eu work --verbose'],
    ['ready', 'glm-on && claude --dangerously-skip-permissions --model opus'],
    ['outer', 'cldo --dangerously-skip-permissions'],
    ['cldo', 'claude --model opus'],
    ['plain', 'cldo --verbose'],
    ['ping', 'pong'],
    ['pong', 'ping --dangerously-skip-permissions'],
    ['newer', 'claude --dangerously-skip-permissions --an-option-of-tomorrow']
])
const resolve = (name: string): string | undefined => ALIASES.get(name)
const thread = (command: string, mode: string | null = 'plan'): string => forkCommand('claude', command, ID, resolve, mode)

test.describe('T1495 a thread starts in its parent\'s mode', () => {
    test('an alias behind environment values', () => {
        expect(thread('A=1 cldy')).toBe(`A=1 claude --permission-mode plan ${WHOLE}`)
        expect(thread('glm-on && A=1 B="two words" cldy --model opus')).toBe(`glm-on && A=1 B="two words" claude --model opus --permission-mode plan ${WHOLE}`)
    })

    test('an alias that runs another alias', () => {
        expect(thread('work')).toBe(`claude --model opus --permission-mode plan ${WHOLE}`)
        expect(thread('A=1 deep --effort high')).toBe(`A=1 REGION=eu claude --model opus --verbose --effort high --permission-mode plan ${WHOLE}`)
    })

    test('an alias that prepares something first', () => {
        expect(thread('ready')).toBe(`glm-on && claude --model opus --permission-mode plan ${WHOLE}`)
        expect(thread('cd /work && ready --verbose')).toBe(`cd /work && glm-on && claude --model opus --verbose --permission-mode plan ${WHOLE}`)
    })

    test('the command the thread keeps for its own restart', () => {
        const kept = (command: string): string => withPermissionMode(forkBaseCommand('claude', command, resolve).stored, 'default', resolve)
        expect(kept('A=1 cldy')).toBe('A=1 claude --permission-mode default')
        expect(kept('work')).toBe('claude --model opus --permission-mode default')
        expect(kept('ready')).toBe('glm-on && claude --model opus --permission-mode default')
    })

    test('one alias is written out as before, and only as far as a mode is named', () => {
        expect(thread('cldy')).toBe(`claude --permission-mode plan ${WHOLE}`)
        expect(thread('glm-on && cldy')).toBe(`glm-on && claude --permission-mode plan ${WHOLE}`)
        expect(thread('outer')).toBe(`cldo --permission-mode plan ${WHOLE}`)
    })

    test('an alias that names no mode stays as the person wrote it, and so does every command while the mode is unknown', () => {
        expect(thread('A=1 plain')).toBe(`A=1 plain --permission-mode plan ${WHOLE}`)
        for (const command of ['A=1 cldy', 'work', 'ready']) expect(thread(command, null)).toBe(`${command} ${WHOLE}`)
    })

    test('aliases that call each other end', () => {
        expect(thread('ping')).toBe(`claude --permission-mode plan ${WHOLE}`)
        expect(withPermissionMode('pong', 'plan', resolve)).toBe('ping --permission-mode plan')
    })

    test('an alias that cannot be read is the agent\'s name alone', () => {
        expect(thread('newer')).toBe(`claude --permission-mode plan ${WHOLE}`)
    })
})
