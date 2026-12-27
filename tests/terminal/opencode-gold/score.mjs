import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const baseline = join(repo, 'tests/terminal/fixtures/opencode/2.5.1')
const groups = ['chat', 'tools', 'retry', 'menu', 'control', 'multi', 'questions', 'permissions', 'narrow', 'partial',
    'prefix', 'collision', 'unbound', 'phone', 'pane60x30', 'pane120x30', 'pane160x20', 'pane160x14', 'completion', 'builtins', 'customReject', 'promptRestart']
const shortInputs = ['emptyShell', 'redo', 'red', 'twoLines', 'at', 'mail', 'digit', 'slash', 'unmatched']
const sources = ['remote', 'elsewhere', 'config', 'home', 'project', 'global']
const commands = [...sources.map(place => 'command-' + place),
    ...['new', 'redo', 'mod', 'compact', 'und', 'find', 'q', 'quit'].map(word => 'screen-' + word)]
const replies = ['Chat', 'API'].flatMap(route => [0, 200, 400].map(ms => 'replies-' + route + '-' + ms))
const edits = replies.map(group => group.replace('replies-', 'edit-'))
const read = (folder, group) => JSON.parse(readFileSync(join(folder, group + '.json'), 'utf8'))
const onlyReplies = process.argv[2] === '--replies'
const options = process.argv.slice(onlyReplies ? 3 : 2)
const frozen = options[0] === '--recorded'
if (options.length && !(frozen && options.length === 2)) throw new Error('Usage: node score.mjs [--replies] [--recorded folder]')
const out = frozen ? options[1] : mkdtempSync(join(tmpdir(), 'opencode-score-'))
const cli = process.env.GOLD_CLIM || join(homedir(), '.claude/skills/climanager-session/scripts/clim.mjs')
let incomplete = false
if (!frozen) {
    if (!onlyReplies && !existsSync(cli)) throw new Error('Set GOLD_CLIM to the path of clim.mjs')
    if (!existsSync(join(repo, 'out/main/index.js'))) throw new Error('Build the Electron app first')
    const home = join(out, 'home')
    mkdirSync(home)
    const previous = ['T1830 OpenCode Chat', 'T1831|T1832', 'T1833|T1834', 'T1835 OpenCode|T1839 OpenCode', 'T1836 OpenCode|T1838 OpenCode', 'T1837 OpenCode',
        'T1846 OpenCode', 'T1847 OpenCode', 'T1850 OpenCode|T1853 phone',
        'T1857 OpenCode Chat 60x30|T1857 OpenCode Chat 120x30', 'T1857 OpenCode Chat 160x', 'T1858 OpenCode final', 'T1858 OpenCode builtins', 'T1862 OpenCode', 'T1863 OpenCode',
        'T1864 OpenCode empty', 'T1864 OpenCode undo|T1864 OpenCode literal (twoLines|at)', 'T1864 OpenCode literal (mail|digit|slash)|T1864 OpenCode unknown',
        ...sources.map(place => 'T1866 OpenCode command from ' + place),
        'T1867 OpenCode screen /(new|redo|mod|compact)$', 'T1867 OpenCode screen /(und|find|q|quit)$']
    const added = replies.map(group => 'T1869 OpenCode slash replies ' + group.split('-').slice(1).join(' ') + 'ms$')
    const duringCompletion = edits.map(group => 'T1871 OpenCode input during completion ' + group.split('-').slice(1).join(' ') + 'ms$')
    for (const selection of onlyReplies ? added : [...previous, ...added, ...duringCompletion]) {
        const args = ['env', '-i', 'HOME=' + home, 'PATH=' + process.env.PATH, 'LANG=en_US.UTF-8', 'SHELL=/bin/zsh',
            'GOLD_CLIM=' + cli, 'GOLD_OUT=' + out, 'node_modules/.bin/playwright', 'test',
            'tests/terminal/t18(3[0569]|46|5[078]|6[24679]|71)-opencode-gold.spec.ts', 'tests/terminal/t1853-opencode-phone.spec.ts', '--output', join(out, 'playwright'), '--workers=1', '--retries=0', '-g', selection]
        const result = spawnSync('heavy-run', ['--short', '--', ...args], { cwd: repo, stdio: 'inherit' })
        if (result.error) throw result.error
        if (result.status !== 0) incomplete = true
    }
}
console.log(frozen ? 'Recorded results' : 'Live results in ' + out)
if (!onlyReplies) {
    console.log('| Case | Result | Evidence |')
    console.log('| --- | --- | --- |')
}
let total = 0
let passed = 0
let missing = 0
let deferred = 0
let regressions = 0
let comparisons = 0
const headers = new Map([
    [shortInputs[0], 'main f0f87b5d0 | 28edb1f3c'],
    [commands[0], 'main 508df1bbd | 342613b13'],
    [replies[0], 'main 508df1bbd | 3f32b0dd5'],
    [edits[0], 'main 201a13ea2 | a7cd1a7a8']
])
for (const group of onlyReplies ? replies : [...groups, ...shortInputs, ...commands, ...replies, ...edits]) {
    const revisions = headers.get(group)
    if (revisions) {
        console.log('\n| Case | ' + revisions + ' | Result | Evidence |')
        console.log('| --- | --- | --- | --- | --- |')
    }
    const reference = read(baseline, group)
    const data = existsSync(join(out, group + '.json')) ? read(out, group) : undefined
    if (data && data.version !== reference.version) throw new Error('OpenCode version changed')
    const expected = reference.cases
    if (data && data.scores.length !== expected.length) incomplete = true
    for (const { name, input, expected: criterion, main, before } of expected) {
        total++
        const row = data?.scores.find(item => item.name === name)
        if (row && (row.input !== input || row.expected !== criterion)) throw new Error('Case definition changed: ' + name)
        if (!row) missing++
        if (row?.pass) passed++
        const space = group === 'chat' && name === 'multiline' && !row?.pass && row?.actual.endsWith(', one trailing space')
        if (space) deferred++
        const status = space ? '고치지 않음 · 줄별 전송은 작은 창에서 글이 누락됨 (#84)' : !row ? 'MISSING' : row.pass ? 'PASS' : 'FAIL'
        const columns = ['|', replies.includes(group) || edits.includes(group) ? input : group + '/' + name, '|']
        if (!groups.includes(group)) {
            for (const old of [main, before]) columns.push((old.pass ? 'PASS ' : 'FAIL ') + old.actual, '|')
            if (row) comparisons++
            if (main.pass && row && !row.pass) regressions++
        }
        console.log(...columns, status, '|', row?.actual ?? '', '|')
    }
}
console.log('\nCases compared with main ' + comparisons + ', regressions ' + regressions)
console.log('Passed ' + passed + '/' + total + ', failed ' + (total - passed - missing - deferred) + ', deferred ' + deferred + ', missing ' + missing)
if (incomplete || missing) process.exitCode = 2
else if (passed !== total) process.exitCode = 1
