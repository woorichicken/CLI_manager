import { expect, test } from '@playwright/test'
import { agentResumeInput, decideAgentCommand } from '../../src/shared/agentCommand'
import { forkBaseCommand } from '../../src/main/chatFork'
import { firstPromptAgent } from '../../src/main/firstPrompt'
import { remoteStartCommand } from '../../src/main/remoteResume'
import { resumeCommandFor } from '../../src/renderer/src/utils/resumeCommand'

/**
 * T1560 — what is kept of an agent's command: never its first words; its known options on either side of them; and of a
 * line that cannot be read to its end, what stands before the first words and the safe options behind them.
 */
type Agent = 'claude' | 'codex'
const ID = '00000000-0000-4000-8000-000000001560'
const ALIASES: Record<string, string> = {
    cldy: 'claude --dangerously-skip-permissions', cld: 'claude --model opus --verbose', cldplan: 'claude --permission-mode plan', worded: 'claude "hello" --model opus',
    work: 'A_DIR=/w claude --dangerously-skip-permissions --model opus', works: 'work --verbose', cx: 'codex --yolo', cxm: 'codex -m o --search'
}
const alias = (name: string): string | undefined => ALIASES[name]

const READ: Array<[Agent, string, string]> = [
    ['claude', 'claude "fix it" --model opus', 'claude --model opus'],
    ['claude', 'cldy "fix it" --model=opus', 'cldy --model=opus'],
    ['claude', 'cld --effort high fix it now --model haiku --verbose', 'cld --effort high --model haiku --verbose'],
    ['claude', 'cldy --permission-mode default "fix it" --permission-mode plan', 'cldy --permission-mode default --permission-mode plan'],
    ['claude', 'cld "fix it" --disallowedTools Bash "Edit(/w/*)"', 'cld --disallowedTools Bash "Edit(/w/*)"'],
    ['claude', 'cld "fix it" --tools ""', 'cld --tools ""'],
    ['claude', 'cld "fix it" --tools=', 'cld --tools='],
    ['claude', 'cd /w && cldy "fix it" --model "opus"', 'cd /w && cldy --model "opus"'],
    ['claude', `cld "fix it" --resume ${ID} --verbose`, 'cld --verbose'],
    ['claude', 'cld "use --verbose"', 'cld'],
    ['claude', 'cld fix - it', 'cld'],
    ['claude', 'cld "fix it" -- --verbose', 'cld'],
    ['claude', 'cld -- "fix it" --verbose', 'cld'],
    ['claude', 'cld fix mcp config', 'cld'],
    ['claude', 'cld "fix it" --verbose > out.txt', 'cld --verbose'],
    ['claude', 'cld --verbose # the usual', 'cld --verbose'],
    ['claude', 'cld "fix it" --tools Read # the usual', 'cld --tools Read'],
    ['claude', 'cld "fix it" --tools Read 2>&1', 'cld --tools Read'],
    ['codex', 'cx "fix it" -m o -C ~/w', 'cx -m o -C ~/w'],
    ['codex', `cx "fix it" resume ${ID} -m o`, 'cx'],
    ['codex', `codex -s danger-full-access "fix it" resume ${ID} -s read-only`, 'codex -s danger-full-access'],
    ['codex', `cx "fix it" --search resume ${ID} -a on-request`, 'cx --search'],
    ['codex', 'codex "resume the work" --search', 'codex --search'],
    ['codex', 'codex "look" -i a.png', 'codex'],
    ['codex', 'codex -m o -i a.png b.png --search "look"', 'codex -m o --search'],
    ['codex', 'codex --image=a.png "look" --search', 'codex --search'],
    ['claude', 'cld "fix it" 2>&1 | tee -a log', 'cld'],
    ['claude', 'cldy "fix it" --verbose | grep "$X" --color', 'cldy --verbose'],
    ['claude', 'claude fix\u3000--dangerously-skip-permissions it', 'claude'],
    ['claude', 'claude fix\u00a0--verbose it', 'claude'],
    ['codex', `codex -m a resume ${ID} "go" -m b`, 'codex -m a'],
    ['codex', `codex -s read-only resume ${ID} --model=b -c a=1`, 'codex -s read-only --model=b -c a=1'],
    ['codex', `cxm resume ${ID} "go" --model b --yolo`, 'cxm'],
    ['codex', `cxm resume ${ID} "go" -a on-request -s read-only`, 'cxm']
]
for (const [index, [agent, line, kept]] of READ.entries()) {
    test(`T1560 a line, ${index + 1} (${agent})`, () => {
        expect(decideAgentCommand(line, agent, alias)).toEqual({ storedCommand: kept, inputCommand: kept, recognized: true, confident: true, stripped: true })
        expect(decideAgentCommand(kept, agent, alias), 'read again').toMatchObject({ inputCommand: kept, confident: true, stripped: false })
    })
}

/** Something behind the first words cannot be read. */
const NOT_TO_ITS_END: Array<[Agent, string, string]> = [
    ['claude', 'claude --model opus "fix it" --future x', 'claude --model opus'],
    ['claude', 'claude --permission-mode plan "fix it" --debug', 'claude --permission-mode plan'],
    ['claude', 'cd /w && cldplan "fix it" --debug', 'cd /w && cldplan'],
    ['claude', 'A=1 cld --name one "fix it" "$MORE"', 'A=1 cld --name one'],
    ['claude', 'cld "fix it" > out.txt --verbose | tee -a log', 'cld'],
    ['claude', 'cld "fix it" > out.txt --verbose', 'cld'],
    ['claude', 'cld --tools "" --verbose "fix it" --debug', 'cld --tools "" --verbose'],
    ['claude', 'cld "fix it" --effort high --mcp-config a.json --future', 'cld --effort high'],
    ['claude', 'cld "fix it" --model', 'cld'],
    ['claude', 'cld "fix it" -p', 'cld'],
    ['claude', 'cld "fix it" --continue', 'cld'],
    ['claude', 'cld "fix it" --resume other', 'cld'],
    ['claude', 'cd /w && cldy --verbose "fix it" --debug', 'cd /w && claude --verbose'],
    ['claude', 'work "fix it" --debug', 'A_DIR=/w claude --model opus'],
    ['claude', 'cd /w && works "fix it" --debug', 'cd /w && A_DIR=/w claude --model opus --verbose'],
    ['claude', 'claude --add-dir /a /b --verbose --allowedTools Read --model opus "fix it" --debug', 'claude --verbose --model opus'],
    ['codex', 'codex -m o "fix it" -mo3', 'codex -m o'],
    ['codex', 'codex -s workspace-write -a on-request "fix it" --future', 'codex -s workspace-write -a on-request'],
    ['codex', 'A_DIR=/c codex "fix it" --future', 'A_DIR=/c codex'],
    ['codex', `codex -c 'sandbox_mode="read-only"' -c model_reasoning_effort=high -c a=b "fix it" --future`, `codex -c 'sandbox_mode="read-only"' -c model_reasoning_effort=high -c a=b`],
    ['codex', 'cxm "fix it" --future', 'cxm'],
    ['codex', `codex -C /w resume ${ID} "go" -C /w --all`, 'codex -C /w'],
    ['codex', `codex -c "sandbox_mode='read-only'" "fix it" --future`, `codex -c "sandbox_mode='read-only'"`],
    ['codex', `codex -c 'approval_policy = "untrusted"' "fix it" --future`, `codex -c 'approval_policy = "untrusted"'`],
    ['codex', 'codex -c sandbox_workspace_write.network_access=false -c web_search=disabled "fix it" --future', 'codex -c sandbox_workspace_write.network_access=false -c web_search=disabled'],
    ['codex', 'codex -c sandbox_workspace_write.network_access=true -c sandbox_mode=danger-full-access -c approval_policy=never "fix it" --future', 'codex'],
    ['codex', 'codex "fix it" -c web_search=disabled --future', 'codex'],
    ['codex', `codex -c 'default_permissions=":read-only"' -c 'projects."/w".trust_level="untrusted"' -c sandbox_workspace_write.exclude_slash_tmp=true "fix it" --future`, `codex -c 'default_permissions=":read-only"' -c 'projects."/w".trust_level="untrusted"' -c sandbox_workspace_write.exclude_slash_tmp=true`],
    ['codex', `codex -c 'default_permissions=":danger-full-access"' -c 'projects."/w".trust_level="trusted"' "fix it" --future`, 'codex'],
    ['codex', 'cx --search "fix it" --future', 'codex --search'],
    ['codex', 'codex -m o # was --search', 'codex -m o'],
    ['codex', 'codex -m o -i a.png "look" --future', 'codex -m o'],
    ['codex', 'codex -i a.png --search "look" --future', 'codex --search']
]
for (const [index, [agent, line, kept]] of NOT_TO_ITS_END.entries()) {
    test(`T1560 a line that cannot be read to its end, ${index + 1} (${agent})`, () => {
        expect(decideAgentCommand(line, agent, alias)).toEqual({ storedCommand: kept, inputCommand: kept, recognized: true, confident: false, stripped: false })
        expect(decideAgentCommand(kept, agent, alias).inputCommand, 'read again').toBe(kept)
    })
}

test('T1560 a line that cannot be read before its first words gives the agent and the safe options read so far', () => {
    for (const [line, kept] of [['cld --future x "fix it"', 'claude --model opus'], ['cd /w && cldplan --verbose --debug "fix it"', 'claude --permission-mode plan'], ['cldy --debug', 'claude'], ['worded', 'claude --model opus'], ['claude --effort high "$WORDS"', 'claude --effort high']]) {
        expect(decideAgentCommand(line, 'claude', alias), line).toEqual({ storedCommand: line, inputCommand: kept, recognized: true, confident: false, stripped: false })
    }
})

test('T1560 of a running process nothing behind the start of its first words is read as an option', () => {
    const of = (argv: string, agent: Agent = 'claude') => decideAgentCommand(argv, agent, alias, 'process')
    // The word right behind `-i` is a picture, and what follows it an option again; only a second word may be the first words
    for (const [argv, kept] of [
        ['codex -i a.png -s read-only', 'codex -s read-only'], ['codex -i a.png -m o', 'codex -m o'], ['codex --image a.png --search look at it', 'codex --search'], ['codex -m o -i a.png', 'codex -m o']
    ]) expect(of(argv, 'codex'), argv).toMatchObject({ storedCommand: kept, inputCommand: kept, confident: true })
    expect(of('claude --model opus fix - it -- now > $X # y')).toMatchObject({ storedCommand: 'claude --model opus', inputCommand: 'claude --model opus', confident: true })
    for (const [agent, argv, kept] of [
        ['claude', 'claude --model opus what does --verbose do', 'claude --model opus'], ['codex', '/x/bin/codex -m o what does --search do', '/x/bin/codex -m o'], ['codex', 'node /x/codex.js -m o -i a.png what does --search do', 'node /x/codex.js -m o'],
        ['claude', 'claude --add-dir /a --verbose never use --add-dir /b', 'claude --verbose']
    ] as const) expect(of(argv, agent), argv).toEqual({ storedCommand: kept, inputCommand: kept, recognized: true, confident: false, stripped: false })
})

test('T1560 the first words of a running process are never saved', () => {
    const words = ['one; two', 'one && two', 'one; claude two', 'one && codex two', "it's one", 'one `two`', 'one $(two)', '$(one) two', 'one | two', '| one', '> one', 'one & two', '# one', 'one\ntwo', '"one two', 'one --future two', '--future one', '-- one; two', 'one --model']
    for (const agent of ['claude', 'codex'] as const) for (const before of ['', ' --model opus', ' --future', ' --model opus --verbose', ' --model opus --search', ' --search -i a.png']) for (const after of words) {
        const { storedCommand, inputCommand } = decideAgentCommand(`${agent}${before} ${after}`, agent, alias, 'process')
        expect(storedCommand, `${before} ${after}`).toBe(inputCommand)
        expect(storedCommand, `${before} ${after}`).not.toMatch(/one|two|[;&|`$#>\n]/)
    }
})

test('T1560 a value may start with #', () => {
    for (const line of ['cd /w && cldplan --name #12', 'claude --name #12 --permission-mode plan', 'claude --name #12 # note --verbose', 'claude --add-dir /a #b --permission-mode plan', 'claude --tools Read # the usual']) expect(decideAgentCommand(line, 'claude', alias).inputCommand, line).toBe(line.replace(/ # .*/, ''))
})

test('T1560 another Mac is given an alias by its name, not what it stands for here', () => {
    const there = (command: string, agent: Agent = 'claude') => remoteStartCommand({ host: 'h', command, conversation: { agent, id: ID } }, true, alias)
    expect(there('work "fix it" --debug')).toBe(agentResumeInput('work', 'claude', ID))
    expect(there('cd /w && cldy --verbose "fix it" --debug')).toBe(agentResumeInput('cd /w && cldy --verbose', 'claude', ID))
    expect(there('cx --search "fix it" --future', 'codex')).toBe(agentResumeInput('cx --search', 'codex', ID))
    expect(there('worded --debug'), 'an alias with first words of its own').not.toContain('worded')
})

test('T1560 every way a conversation is opened again types the same command', () => {
    for (const [agent, line, kept] of [['claude', 'cd /w && cld "fix it" --effort high', 'cd /w && cld --effort high'], ['claude', 'cd /w && cld "fix it" --debug', 'cd /w && cld'], ['codex', 'codex -m o "look" -i a.png', 'codex -m o'], ['codex', 'A=1 /x/codex "fix it" --future', 'A=1 /x/codex']] as const) {
        const typed = agentResumeInput(kept, agent, ID)
        expect(resumeCommandFor({ cliSessionId: ID, cliToolName: agent, cliCommand: line }, alias), line).toBe(typed)
        expect(remoteStartCommand({ host: 'h', command: line, conversation: { agent, id: ID } }, true, alias), line).toBe(typed)
        expect(forkBaseCommand(agent, line, alias), line).toEqual({ input: kept, stored: kept })
        expect(firstPromptAgent(line, 'hello', alias), 'it has first words of its own').toBeNull()
    }
})
