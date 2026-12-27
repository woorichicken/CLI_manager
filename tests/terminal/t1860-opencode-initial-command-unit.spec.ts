import { expect, test } from '@playwright/test'
import { opencodeInitialAfterNew } from '../../src/shared/agentCommand'

const afterNew = (initial?: string) => opencodeInitialAfterNew(initial, 'opencode --standalone')
const original = 'cd "my project" && env OPENCODE_DB="$PWD/store" oc\t--agent "plan"'

test('T1860 /new preserves the launch prefix, alias, options and their spacing', () => {
    for (const command of [
        original, '  myAlias\t--model "other/model"  ', 'echo --session ses_old && oc',
        'oc --agent "-s" ses_old', 'opencode --model "--prompt" ~/project'
    ]) expect(afterNew(command), command).toBe(command)
})

test('T1860 /new drops session selection regardless of the id, including continuation and fork', () => {
    for (const option of ['--session ses_old', '--session=ses_other', '-s=ses_old', '-s ses_other', '-s "ses_old"', "--session='ses_old'",
        '--continue', '-c', '--fork', '--fork=true', '--continue=true', '--continue --fork', '-c -s ses_other --fork', '--session ses_old2 --fork']) {
        expect(afterNew(original + ' ' + option), option).toBe(original)
        expect(afterNew(original + ' ' + option + '  --standalone'), option).toBe(original + '  --standalone')
    }
})

test('T1860 /new removes the entire first prompt, even when it quotes flags or shell separators', () => {
    for (const option of ['--prompt "버그 고쳐줘"', "--prompt='text && --agent build'", '-p "two words"', '-p=word',
        '--prompt "explain --session ses_other" --fork', '--prompt explain\\ this', '--prompt one -c --prompt=two']) {
        expect(afterNew(original + ' ' + option + ' --log-level debug'), option).toBe(original + ' --log-level debug')
    }
    expect(afterNew('oc -s ses_old --prompt "explain -s ses_old"')).toBe('oc')
    expect(afterNew('opencode --prompt "fix this" --agent plan -m a/b')).toBe('opencode --agent plan -m a/b')
})

test('T1860 /new falls back to the filtered running command when the boundaries are uncertain', () => {
    for (const line of ['oc --prompt "unfinished', 'oc --prompt $WORDS', 'oc --prompt "$(echo hi)"', 'oc $ARGS',
        'oc --prompt look at -s ses_old', 'oc --prompt', 'oc --prompt "work" > out', 'oc --prompt one && echo two',
        'opencode --continue && echo done', 'oc --session "$target"', 'oc --prompt "one\ntwo"']) {
        expect(afterNew(line), line).toBe('opencode --standalone')
    }
})

test('T1860 /new after starting manually still reopens an empty OpenCode home', () => {
    expect(afterNew()).toBe('opencode --standalone')
    for (const options of ['--session ses_other --fork', '-c --prompt fix', '-s=ses_other -p fix']) {
        expect(opencodeInitialAfterNew(undefined, 'opencode --standalone ' + options)).toBe('opencode --standalone')
    }
})
