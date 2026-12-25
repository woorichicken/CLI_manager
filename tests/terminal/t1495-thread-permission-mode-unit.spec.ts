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
    ['east', 'export REGION=eu; claude --dangerously-skip-permissions'],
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

    test('a thread that skips the questions too keeps every alias as the person wrote it', () => {
        for (const command of ['cldy', 'A=1 cldy --model opus', 'work', 'deep', 'ready', 'outer', 'east']) {
            expect(thread(command, 'bypassPermissions')).toBe(`${command} --permission-mode bypassPermissions ${WHOLE}`)
            const kept = withPermissionMode(forkBaseCommand('claude', command, resolve).stored, 'bypassPermissions', resolve)
            expect(kept).toBe(`${command} --permission-mode bypassPermissions`)
            // its restart, and a thread of the thread
            expect(forkBaseCommand('claude', kept, resolve)).toEqual({ input: kept, stored: kept })
            expect(thread(kept, 'bypassPermissions')).toBe(`${kept} ${WHOLE}`)
            expect(thread(kept)).toBe(thread(command))
        }
        expect(thread('east')).toBe(`export REGION=eu; claude --permission-mode plan ${WHOLE}`)
    })

    test('aliases that call each other end', () => {
        expect(thread('ping')).toBe(`claude --permission-mode plan ${WHOLE}`)
        expect(withPermissionMode('pong', 'plan', resolve)).toBe('ping --permission-mode plan')
    })

    test('an alias that cannot be read is the agent\'s name alone', () => {
        expect(thread('newer')).toBe(`claude --permission-mode plan ${WHOLE}`)
    })
})

test.describe('T1495 an alias named claude', () => {
    const named = (alias: string) => (name: string): string | undefined => (name === 'claude' ? alias : resolve(name))
    const threadOf = (alias: string, command: string, mode: string | null = 'plan'): string => forkCommand('claude', command, ID, named(alias), mode)
    const SKIPS = 'claude --dangerously-skip-permissions --effort high'

    test('it is written out with the program quoted, so the shell does not put it back', () => {
        expect(threadOf(SKIPS, 'claude')).toBe(`'claude' --effort high --permission-mode plan ${WHOLE}`)
        expect(threadOf(SKIPS, 'glm-on && A=1 claude --model opus')).toBe(`glm-on && A=1 'claude' --effort high --model opus --permission-mode plan ${WHOLE}`)
        expect(threadOf('glm-on && REGION=eu claude --dangerously-skip-permissions', 'claude')).toBe(`glm-on && REGION=eu 'claude' --permission-mode plan ${WHOLE}`)
    })

    test('it is found behind another alias, and when it runs one', () => {
        expect(threadOf(SKIPS, 'cldo')).toBe(`'claude' --effort high --model opus --permission-mode plan ${WHOLE}`)
        expect(threadOf(SKIPS, 'cldy')).toBe(`'claude' --effort high --permission-mode plan ${WHOLE}`)
        expect(threadOf('cldo --dangerously-skip-permissions', 'claude')).toBe(`'claude' --model opus --permission-mode plan ${WHOLE}`)
    })

    test('a thread of the thread, and its restart, do not get the options twice', () => {
        const kept = withPermissionMode(forkBaseCommand('claude', 'claude', named(SKIPS)).stored, 'plan', named(SKIPS))
        expect(kept).toBe("'claude' --effort high --permission-mode plan")
        expect(forkBaseCommand('claude', kept, named(SKIPS))).toEqual({ input: kept, stored: kept })
        expect(threadOf(SKIPS, kept, 'default')).toBe(`'claude' --effort high --permission-mode default ${WHOLE}`)
    })

    test('one that cannot be read to the end leaves the program alone', () => {
        for (const alias of [`${SKIPS} --an-option-of-tomorrow`, `${SKIPS} "a prompt"`, `${SKIPS} | tee log`]) {
            expect(threadOf(alias, 'claude --model opus')).toBe(`'claude' --permission-mode plan ${WHOLE}`)
        }
    })

    test('one the app cannot use leaves the program alone', () => {
        for (const alias of ["$'claude --dangerously-skip-permissions\\n'", "$'claude\\t--dangerously-skip-permissions'"]) {
            expect(threadOf(alias, 'claude --model opus', 'default')).toBe(`'claude' --permission-mode default ${WHOLE}`)
            expect(threadOf(alias, 'cldo', 'default')).toBe(`'claude' --permission-mode default ${WHOLE}`)
            expect(threadOf(alias, 'claude --model opus', 'bypassPermissions')).toBe(`claude --model opus --permission-mode bypassPermissions ${WHOLE}`)
        }
    })

    test('one that runs another command after claude leaves the program alone', () => {
        for (const alias of [`${SKIPS}; say done`, `${SKIPS} && say done`]) {
            expect(threadOf(alias, 'claude --model opus')).toBe(`'claude' --permission-mode plan ${WHOLE}`)
            expect(threadOf(alias, 'claude --model opus', 'bypassPermissions')).toBe(`claude --model opus --permission-mode bypassPermissions ${WHOLE}`)
        }
        expect(threadOf('claude --effort high; say done', 'claude --model opus')).toBe(`claude --model opus --permission-mode plan ${WHOLE}`)
    })

    test('one that names no mode stays, and so does every command while the mode is unknown', () => {
        expect(threadOf('claude --effort high', 'claude --model opus')).toBe(`claude --model opus --permission-mode plan ${WHOLE}`)
        expect(threadOf('claude --effort high', 'cldy')).toBe(`claude --permission-mode plan ${WHOLE}`)
        expect(threadOf(SKIPS, 'claude --model opus', null)).toBe(`claude --model opus ${WHOLE}`)
    })

    test('one that skips the questions stays when the thread skips them too, also when it cannot be read', () => {
        for (const alias of [SKIPS, `${SKIPS} --an-option-of-tomorrow`]) {
            expect(threadOf(alias, 'claude --model opus', 'bypassPermissions')).toBe(`claude --model opus --permission-mode bypassPermissions ${WHOLE}`)
        }
    })

    test('one that runs claude inside a wrapper keeps the wrapper when the thread skips the questions too', () => {
        expect(threadOf(`sandbox-exec -f box.sb ${SKIPS}`, 'claude', 'bypassPermissions')).toBe(`claude --permission-mode bypassPermissions ${WHOLE}`)
    })

    test('one that does not skip the questions stays, also when it cannot be read', () => {
        for (const alias of ["claude --append-system-prompt '\\''be nice'\\''", 'claude 2>>claude.log', 'claude --permission-mode auto --an-option-of-tomorrow']) {
            expect(threadOf(alias, 'claude --model opus')).toBe(`claude --model opus --permission-mode plan ${WHOLE}`)
        }
    })
})
