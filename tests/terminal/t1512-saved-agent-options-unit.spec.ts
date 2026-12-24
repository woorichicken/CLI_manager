import { expect, test } from '@playwright/test'
import { resumableCommand as agyCommand } from '../../src/main/AgySessionSync'
import { resumableCommand as opencodeCommand } from '../../src/main/OpencodeSessionSync'

/** T1512 — the options of a running agy or OpenCode are saved whatever its first prompt holds. `ps` prints no quotes. */

test('agy keeps its options', () => {
    expect(agyCommand("agy --sandbox don't touch the db")).toBe('agy --sandbox')
    expect(agyCommand("agy --model m --add-dir /w/other it's {broken} $HOME `now`")).toBe('agy --model m --add-dir /w/other')
    expect(agyCommand("agy --effort high -i what's this")).toBe('agy --effort high')
    expect(agyCommand("agy --prompt-interactive=what's this --mode plan")).toBe('agy --mode plan')
    expect(agyCommand("agy don't touch the db --sandbox")).toBe('agy --sandbox')
})

test('OpenCode keeps its options', () => {
    expect(opencodeCommand("opencode -m a/b --agent plan --prompt don't touch the db")).toBe('opencode -m a/b --agent plan')
    expect(opencodeCommand("opencode --log-level DEBUG --prompt=it's {broken}")).toBe('opencode --log-level DEBUG')
})

test('an option that cannot be handed back word for word still gives the plain command', () => {
    for (const args of ['agy --settings {"a":1} hello', "agy --add-dir /it's/here --sandbox", 'agy --model $M', '/it\'s/bin/agy --model m']) expect(agyCommand(args), args).toBe('agy')
    for (const args of ["opencode --agent it's -m a/b", 'opencode -m $M --prompt hello', "/it's/bin/opencode -m a/b"]) expect(opencodeCommand(args), args).toBe('opencode')
})
