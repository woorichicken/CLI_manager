import { expect, test } from '@playwright/test'
import { agyStartCommand, resumableCommand as agyCommand } from '../../src/main/AgySessionSync'
import { opencodeStartCommand, resumableCommand as opencodeCommand } from '../../src/main/OpencodeSessionSync'
import { remoteStartCommand } from '../../src/main/remoteResume'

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

test('OpenCode keeps the agent that may not edit also when it stands after the first prompt', () => {
    expect(opencodeCommand('opencode --prompt fix it --agent plan -m a/b')).toBe('opencode --agent plan')
    expect(opencodeCommand('opencode --prompt fix it --agent=plan')).toBe('opencode --agent plan')
    expect(opencodeCommand('opencode --agent build --prompt fix it --agent plan')).toBe('opencode --agent build')
    expect(opencodeCommand('opencode --prompt fix it --agent build')).toBe('opencode')
    expect(opencodeStartCommand('opencode --prompt "fix it" --agent plan -m a/b')).toBe('opencode --agent plan')
    expect(opencodeStartCommand('opencode --prompt "use --agent plan"')).toBe('opencode')
})

test('a one-shot run of agy is not started again', () => {
    for (const stored of ['agy -p "fix it"', 'agy --print="fix"', 'agy --print=fix', 'agy --sandbox --prompt "fix it"', 'agy -p fix']) expect(agyStartCommand(stored), stored).toBe('agy')
    expect(agyStartCommand('agy --hub-port 4500 --sandbox "fix it"')).toBe('agy --hub-port 4500 --sandbox')
})

test('an option that cannot be handed back word for word still gives the plain command', () => {
    for (const args of ['agy --settings {"a":1} hello', "agy --add-dir /it's/here --sandbox", 'agy --model $M', '/it\'s/bin/agy --model m']) expect(agyCommand(args), args).toBe('agy')
    for (const args of ["opencode --agent it's -m a/b", 'opencode -m $M --prompt hello', "/it's/bin/opencode -m a/b"]) expect(opencodeCommand(args), args).toBe('opencode')
})

test('a command as the person wrote it, its first prompt in quotes, keeps its options', () => {
    expect(agyStartCommand('agy --sandbox "fix it"')).toBe('agy --sandbox')
    expect(agyStartCommand(`agy --model "m-1" --mode plan -i 'what is "this"; $(x)'`)).toBe('agy --model m-1 --mode plan')
    expect(agyStartCommand('agy "fix it" --sandbox')).toBe('agy --sandbox')
    expect(agyStartCommand('agy "add --sandbox to the docs"')).toBe('agy')
    expect(opencodeStartCommand('opencode --agent plan --prompt "fix it"')).toBe('opencode --agent plan')
    expect(opencodeStartCommand(`opencode ~/work -m a/b --prompt='fix it'`)).toBe('opencode ~/work -m a/b')
    expect(opencodeStartCommand('opencode mini -m a/b --prompt "fix it"')).toBe('opencode mini -m a/b')
})

test('and nothing else of it reaches the shell', () => {
    for (const stored of ['agy --model "a b" "fix"', 'agy --model $M "fix"', 'agy --sandbox "fix', 'cd /w && agy --sandbox "fix"', 'agy --sandbox "fix" && rm x', 'agy --sandbox "fix" | tee x', 'agy --sandbox\nrm "x"', 'A=1 agy --sandbox "fix"', 'agy --add-dir "/a;b" "fix"', 'agy\t--sandbox "fix"', 'agy  --sandbox "fix"', 'agy --model `m` "fix"', 'agy --model "$(m)" "fix"', 'agy --model a\\ b "fix"']) expect(agyStartCommand(stored), stored).toBe('agy')
    for (const stored of ['opencode "~/work"', 'opencode "~/work" --prompt "fix"', 'opencode -m "a b" --prompt "fix"', 'opencode run --prompt "fix"', 'opencode --agent plan --prompt "fix"; rm x', 'opencode --agent `x` --prompt "fix"']) expect(opencodeStartCommand(stored), stored).toBe('opencode')
})

test('a session on another Mac is opened again with them', () => {
    const id = '00000000-0000-4000-8000-000000001512'
    expect(remoteStartCommand({ host: 'h', command: 'agy --sandbox "fix it"', conversation: { agent: 'agy', id } }, true)).toBe(`agy --sandbox --conversation ${id}`)
    expect(remoteStartCommand({ host: 'h', command: 'opencode --agent plan --prompt "fix it"', conversation: { agent: 'opencode', id: 'ses_abc' } }, true)).toBe('opencode --agent plan --session ses_abc')
})
