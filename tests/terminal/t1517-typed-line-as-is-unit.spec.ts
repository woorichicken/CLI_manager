import { expect, test } from '@playwright/test'
import { CLISessionTracker } from '../../src/main/CLISessionTracker'

/**
 * T1517 — A line that starts an agent is typed anew with its session id only when the app saw all of it. One with a
 * letter outside ASCII, a completion or an editing key goes to the shell as it was typed, and what is kept for a restart
 * is the agent's command without the commands before it.
 */
/** What zsh prints with a new prompt, and a pager as it closes (measured 2026-12-25 with zsh 5.9, bash 3.2 and less). */
const PROMPT = '<prompt>'
const PAGER_OPEN = '<pager open>'
const PAGER_CLOSED = '<pager closed>'
/** The app starts anew and takes the terminal over from the daemon. */
const TAKEN_OVER = '<taken over>'
/** oh-my-zsh: its prompt, and what it prints at an Enter. */
const KEYPAD_PROMPT = '<prompt with the keypad on>'
const KEYPAD_ENTER = '<enter with the keypad off>'
const PROMPT_AROUND_IT = '<prompt, pager closed, prompt>'
const IN_TWO_PIECES = ['<pager closed, 1>', '<pager closed, 2>']
const PRINTED: Record<string, string> = { [PROMPT]: '\x1b[JREADY> \x1b[K\x1b[?2004h', [PAGER_OPEN]: '\x1b[?1h\x1b=\r', [PAGER_CLOSED]: '\r\x1b[K\x1b[?1l\x1b>', [KEYPAD_PROMPT]: '\x1b[?2004h\x1b[?1h\x1b=', [KEYPAD_ENTER]: '\x1b[?1l\x1b>\x1b[?2004l\r\r\n', [IN_TWO_PIECES[0]]: '\r\x1b[K\x1b[?', [IN_TWO_PIECES[1]]: '1l\x1b>' }
PRINTED[PROMPT_AROUND_IT] = PRINTED[PROMPT] + PRINTED[PAGER_CLOSED] + PRINTED[PROMPT]

const SESSION = / --session-id [0-9a-f-]{36}\r$/

function type(tracker: CLISessionTracker, keys: string[]): { rewritten: string | null; kept: string | null } {
    let rewritten: string | null = null
    let kept: string | null = null
    tracker.onCodexStarted = (_id, line) => { kept = line }
    tracker.onSessionDetected = (info) => { kept = info.baseCommand }
    for (const key of keys) {
        if (key === TAKEN_OVER) tracker.noteTakenOver('t')
        if (key in PRINTED) tracker.noteOutput('t', PRINTED[key])
        if (key === TAKEN_OVER || key in PRINTED) continue
        tracker.processInput('t', key, (start) => {
            if (tracker.mayTypeAgain(start)) tracker.submitToShell('t', start.typed, key, (data) => { if (data !== '\x15' && data !== key) rewritten = data })
            else tracker.codexGivenToShell('t', start)
        })
    }
    return { rewritten, kept }
}

function newTracker(): CLISessionTracker {
    const tracker = new CLISessionTracker()
    tracker.setAliases({ cldy: 'claude --dangerously-skip-permissions', cx: 'codex --yolo' })
    return tracker
}

const AS_TYPED: Record<string, string[]> = {
    'a Korean folder': [...'cd ~/작업 && claude'],
    'two syllables in one piece': [...'cd ~/', '작업', ...' && claude'],
    'an accent': [...'cd ~/caf\u00e9 && claude'],
    'a completed name': [...'cd pro', '\t', ...'&& claude'],
    'a word erased with Ctrl+W': [...'cd one', '\x17', ...'two && claude'],
    'typed at the start with Ctrl+A': [...'claude', '\x01', ...'cd two && '],
    'an arrow in the middle': [...'cd one', '\x1b[D', ...'two && claude'],
    'after a recalled command': ['\x1b[A', ...' && cd two && claude'],
    'after a recalled command, Ctrl+P': ['\x10', ...' && cd two && claude'],
    'after a paste': ['\x1b[200~cd one\x1b[201~', ...' && cd two && claude'],
    'a letter erased with Ctrl+D': [...'cd one', '\x04', ...' && cd two && claude'],
    'a Korean option value': [...'cldy --add-dir ~/문서'],
    'a word erased with Option+Backspace': [...'cd one && cldx', '\x1b\x7f', ...'cldy'],
    'an arrow, then the agent': [...'cd one && ', '\x1b[D', '\x1b[C', ...'cldy'],
    'a pasted end of the command before it': [...'cd ', '\x1b[200~one &&\x1b[201~', ...' cldy'],
    'the agent alone behind an arrow': ['\x1b[A', '\x1b[B', ...'cldy --model opus'],
    'the agent alone behind a paste': ['\x1b[200~cd one && \x1b[201~', ...'cldy'],
    'the agent alone behind a line put back with Ctrl+Y': ['\x19', ...'cldy'],
    'names listed with Ctrl+D behind a recalled command': ['\x1b[A', '\x04', '\x04', ...' && claude'],
    'a prompt in the middle of it': [...'cd one &', PROMPT, ...'& claude'],
    'a prompt in the middle of the agent': [...'cl', PROMPT, ...'dy'],
    'a program closed in the middle of it': [...'cd one; ', PAGER_CLOSED, PROMPT, ...'claude'],
    'a program closed after its first letter': ['c', PAGER_CLOSED, PROMPT, ...'d one; claude'],
    'a prompt, a program closed and a prompt in one piece': ['c', PROMPT_AROUND_IT, ...'d one; claude'],
    'a line of another command, a program closed in the middle': [...'echo ', PAGER_CLOSED, PROMPT, ...'claude'],
    'the keypad off in the middle of it': [KEYPAD_PROMPT, ...'true', '\r', 'q', KEYPAD_ENTER, KEYPAD_PROMPT, ...' claude'],
    'the keypad off in the middle of it, after two lines': [KEYPAD_PROMPT, ...'true', '\r', ...'true', '\r', KEYPAD_ENTER, KEYPAD_PROMPT, 'q', KEYPAD_ENTER, KEYPAD_PROMPT, ...'=1; claude'],
    'a program opened and closed in the middle of it': [...'git log', '\r', 'q', PAGER_OPEN, PAGER_CLOSED, PROMPT, ...'=1; claude'],
    'the first line of a terminal taken over': [TAKEN_OVER, ...'claude'],
    'the first line of a terminal taken over, with a command before it': [TAKEN_OVER, ...'cd one && claude'],
    'a terminal taken over, letters erased first': [TAKEN_OVER, '\x7f', '\x7f', ...'claude'],
    'a terminal taken over, at its next prompt': [TAKEN_OVER, PROMPT, ...'cd one && claude'],
    'a terminal taken over, a program closed': [TAKEN_OVER, PAGER_CLOSED, ...'claude'],
    'a terminal taken over, an arrow before the prompt': [TAKEN_OVER, '\x1b[A', PROMPT, ...' && claude'],
    'a program closed before it': [PAGER_OPEN, 'q', PAGER_CLOSED, PROMPT, ...'cd one && claude'],
    'a program closed before it, the keypad on': [KEYPAD_PROMPT, ...'git log', '\r', KEYPAD_ENTER, PAGER_OPEN, 'q', PAGER_CLOSED, KEYPAD_PROMPT, ...'cd one && claude'],
    'a program closed before it, a blank first': [...'true', '\r', PAGER_OPEN, 'q', PAGER_CLOSED, PROMPT, ...' claude'],
    'a program closed before it, no prompt told of': [...'true', '\r', PAGER_OPEN, 'q', PAGER_CLOSED, ...'=1; claude'],
    'a program closed after other keys': [PAGER_OPEN, ...'jjq', PAGER_CLOSED, PROMPT, ...'cd one && claude'],
    'a program closed after an arrow': ['\x1b[B', 'q', PAGER_CLOSED, PROMPT, ...'cd one && claude'],
    'a joiner erased': [...'cd e', '\u200d', '\x7f', ...' && claude'],
    'the last letter of a syllable erased': [...'cd ', '\u1100', '\u1161', '\u11a8', '\x7f', ...' && claude'],
    'found with Ctrl+R': ['\x12', ...'cldy'],
    'a combining letter erased': [...'cd e', '\u0301', '\x7f', ...' && claude']
}

for (const [name, keys] of Object.entries(AS_TYPED)) {
    test(`T1517 goes to the shell as typed: ${name}`, () => {
        expect(type(newTracker(), [...keys, '\r'])).toEqual({ rewritten: null, kept: null })
    })
}

const ANEW: Record<string, [string[], string]> = {
    'claude': [[...'claude'], 'claude'],
    'an alias after a setup command': [[...'glm-on && cldy'], 'glm-on && cldy'],
    'a letter erased': [[...'cd onee', '\x7f', ...' && claude'], 'cd one && claude'],
    'Korean letters erased': [[...'치요', '\x7f', '\x7f', ...'cldy'], 'cldy'],
    'a Korean letter erased in the middle': [[...'cd ~/작', '\x7f', ...'a && claude'], 'cd ~/a && claude'],
    'a terminal taken over, a program ended with Ctrl+D': [[TAKEN_OVER, '\x04', PROMPT, ...'claude'], 'claude'],
    'a terminal taken over, its second line': [[TAKEN_OVER, PROMPT, ...'ls', '\r', ...'cd one && claude'], 'cd one && claude'],
    'a terminal taken over, its line sent': [[TAKEN_OVER, '\r', ...'claude'], 'claude'],
    'a terminal taken over, its line given up': [[TAKEN_OVER, '\x03', ...'claude'], 'claude'],
    'after Ctrl+U': [[...'cd 작업', '\x15', ...'cd one && claude'], 'cd one && claude'],
    'after Ctrl+C': [[...'cd 작업', '\x03', ...'cd one && claude'], 'cd one && claude'],
    'after a Korean line was sent': [[...'echo 작업', '\r', ...'cd one && claude'], 'cd one && claude'],
    'after a line sent in one piece': [['작업', 'ls\r', ...'cd one && claude'], 'cd one && claude'],
    'after a program ended with Ctrl+D': [['\x1b[A', '\x1b[B', '\x04', PROMPT, ...'cd one && claude'], 'cd one && claude'],
    'the screen drawn again with Ctrl+L': [[...'cd one', '\x0c', ...' && claude'], 'cd one && claude']
}

for (const [name, [keys, line]] of Object.entries(ANEW)) {
    test(`T1517 still typed anew with its session id: ${name}`, () => {
        const { rewritten, kept } = type(newTracker(), [...keys, '\r'])
        expect(rewritten).toMatch(SESSION)
        expect(rewritten!.replace(SESSION, '')).toBe(line)
        expect(kept).toBe(line)
    })
}

const CODEX: Record<string, [string[], string]> = {
    'all of it seen': [[...'cd one && cx --model o'], 'cd one && cx --model o'],
    'a Korean folder before it': [[...'cd ~/작업 && cx --model o'], 'cx --model o'],
    'changed inside with Ctrl+W': [[...'codex --yolo', '\x17'], 'codex'],
    'changed inside with Option+Backspace': [[...'codex --yolo', '\x1b\x7f', ...'; codex'], 'codex'],
    'changed inside with Ctrl+W, Korean words': [[...'codex --yolo 작업', '\x17'], 'codex'],
    'its first words in Korean': [[...'cx --model o 로그인 고쳐줘'], 'cx --model o 로그인 고쳐줘'],
    'a pager closed before it': [[PAGER_OPEN, 'q', PAGER_CLOSED, PROMPT, ...'cd one && codex --model o'], 'codex --model o'],
    'a pager closed before it, its last sequence in two pieces': [['q', ...IN_TWO_PIECES, ...'codex --model o'], 'codex --model o'],
    'a prompt drawn after a letter': [['q', PROMPT, ...'cd one && codex --model o'], 'codex --model o'],
    'a program closed after its first letter': [['c', PAGER_CLOSED, PROMPT, ...'odex --model o'], 'codex'],
    'a prompt in the middle of it': [[...'cod', PROMPT, ...'ex --yolo'], 'codex'],
    'a completed name before it': [[...'cd pro', '\t', ...'&& codex'], 'codex'],
    'a recalled command before it': [['\x1b[A', ...' && cd two; codex'], 'codex'],
    'a pasted command before it': [['\x1b[200~cd one\x1b[201~', ...' && cd two && codex'], 'codex']
}

for (const [name, [keys, line]] of Object.entries(CODEX)) {
    test(`T1517 what is kept of a line that starts Codex: ${name}`, () => {
        expect(type(newTracker(), [...keys, '\r'])).toEqual({ rewritten: null, kept: line })
    })
}

const AS_CLDY = 'claude --dangerously-skip-permissions'
interface Reopened { keys?: string[]; ran: string; saved?: string; command: string }

/** The command a Claude found in the terminal is opened again with: `ran` is how `ps` shows it. */
const REOPENED: Record<string, Reopened> = {
    'the last conversation picked again, short': { keys: [...'cldy -c'], ran: `${AS_CLDY} -c`, saved: 'cldy', command: 'cldy' },
    'the last conversation picked again': { keys: [...'cldy --continue'], ran: `${AS_CLDY} --continue`, saved: 'glm-on && cldy', command: 'glm-on && cldy' },
    'another conversation picked, short': { keys: [...'cldy -r'], ran: `${AS_CLDY} -r`, saved: 'cldy', command: 'cldy' },
    'another conversation picked': { keys: [...'cldy --resume'], ran: `${AS_CLDY} --resume`, saved: 'cldy', command: 'cldy' },
    'another conversation picked, other words': { keys: [...'claude -r'], ran: 'claude -r', saved: 'cldy', command: 'claude' },
    'an option behind a flag that has no value': { keys: [...'claude -r --model opus'], ran: 'claude -r --model opus', saved: 'claude --model opus', command: 'claude --model opus' },
    'an alias of an alias': { ran: `${AS_CLDY} --model opus`, saved: 'cldx', command: 'cldx' },
    'an alias of an alias, other words': { ran: 'claude', saved: 'cldx', command: 'claude' },
    'a launcher that `ps` does not show as Claude': { ran: 'node /w/launch.cjs --own x --dangerously-skip-permissions --session-id 1234', saved: 'glm-on && cldy', command: 'glm-on && cldy' },
    'a launcher, first words given': { ran: 'node /w/launch.cjs --dangerously-skip-permissions fix it', saved: 'cldy', command: 'cldy' },
    'a launcher given no words, nor the saved command any': { ran: 'node /w/launch.cjs', saved: 'cld', command: 'cld' },
    'a launcher, other words': { ran: 'node /w/launch.cjs', saved: 'cldy', command: 'claude' },
    'a launcher, more words': { ran: 'node /w/launch.cjs --dangerously-skip-permissions --permission-mode plan', saved: 'cldy', command: 'claude' },
    'a launcher named claude that adds words of its own': { ran: 'node /w/bin/claude.js --own x --model opus', saved: '/w/bin/claude --model opus', command: '/w/bin/claude --model opus' },
    'a launcher, words before the ones saved, 1': { ran: 'node /w/launch.cjs 왜 --dangerously-skip-permissions 쓰면 안 돼', saved: 'cldy', command: 'claude' },
    'a launcher, words before the ones saved, 2': { ran: 'node /w/launch.cjs --append-system-prompt never use --dangerously-skip-permissions', saved: 'cldy', command: 'claude' },
    'a launcher, words before the ones saved, 3': { ran: 'node /w/launch.cjs --disallowedTools Bash --dangerously-skip-permissions', saved: 'cldy', command: 'claude' },
    'another program, a saved command without words': { ran: '/opt/homebrew/bin/claude --permission-mode plan', saved: '~/bin/claude', command: 'claude' },
    'a stand-in without words': { ran: 'sleep 600', saved: 'stand', command: 'stand' },
    'a stand-in that is a shell': { ran: 'sh -c sleep 600 & echo INNER=$!; wait', saved: 'stand', command: 'stand' },
    'a stand-in script with words of its own': { ran: 'node /w/mock-cli/chat-mock.cjs --transcript /w/projects/-w-job/seed.jsonl --copy-transcript --show-args --work-ms 500 --session-id 1234', saved: '/w/bin/claude', command: '/w/bin/claude' },
    'a stand-in script named claude with words of its own': { ran: 'node /w/bin/claude.js --transcript /w/projects/-w-bots-scout/seed.jsonl --copy-transcript --show-args --work-ms 300 --session-id 1234', saved: '/w/bin/claude', command: '/w/bin/claude' },
    'the same program, more words': { ran: '/w/bin/claude --permission-mode plan', saved: '/w/bin/claude', command: 'claude' },
    'another program, other words': { ran: '/opt/homebrew/bin/claude', saved: '/w/bin/claude --dangerously-skip-permissions', command: 'claude' },
    'aliases that name each other': { ran: 'claude', saved: 'loop', command: 'claude' },
    'a prompt drawn after its first letter': { keys: ['c', PROMPT, ...'d sub && cldy'], ran: AS_CLDY, command: 'cldy' },
    'a prompt drawn after its first letter, the same line saved': { keys: ['g', PROMPT, ...'lm-on && cldy'], ran: AS_CLDY, saved: 'glm-on && cldy', command: 'glm-on && cldy' },
    'pasted after a setup command': { keys: ['\x1b[200~glm-on && cldy --model opus\x1b[201~'], ran: `${AS_CLDY} --model opus`, command: 'cldy --model opus' },
    'after a program closed': { keys: [PAGER_OPEN, 'q', PAGER_CLOSED, PROMPT, ...'cldy --model opus'], ran: `${AS_CLDY} --model opus`, command: 'cldy --model opus' },
    'the first line of a terminal taken over': { keys: [TAKEN_OVER, ...'cldy --model opus'], ran: `${AS_CLDY} --model opus`, command: 'cldy --model opus' },
    'the first line of a terminal taken over, as it is saved': { keys: [TAKEN_OVER, ...'glm-on && cldy'], ran: AS_CLDY, saved: 'glm-on && cldy', command: 'glm-on && cldy' },
    'pasted as it is saved': { keys: ['\x1b[200~glm-on && cldy\x1b[201~'], ran: AS_CLDY, saved: 'glm-on && cldy', command: 'glm-on && cldy' },
    'pasted, another line saved': { keys: ['\x1b[200~cd b && cldy\x1b[201~'], ran: AS_CLDY, saved: 'cd a && cldy', command: 'cldy' },
    'a command before it': { keys: ['\x1b[200~make setup && cldy\x1b[201~'], ran: AS_CLDY, command: 'cldy' },
    'an option with a rule': { keys: ['\x1b[200~cd one && cldy --allowedTools "Bash(mysql -pmade-up)"\x1b[201~'], ran: `${AS_CLDY} --allowedTools Bash(mysql -pmade-up)`, command: 'claude' },
    'an option with settings': { keys: [`\x1b[200~cd one; cldy --settings '{"a":"made-up"}'\x1b[201~`], ran: `${AS_CLDY} --settings {"a":"made-up"}`, command: 'claude' },
    'a folder, then its first words': { keys: ['\x1b[200~cd one && cldy --add-dir /w "it is made-up"\x1b[201~'], ran: `${AS_CLDY} --add-dir /w it is made-up`, command: 'cldy --add-dir /w' },
    'words in another order, 1': { keys: ['\x1b[200~cd one && cldy "fix it" --permission-mode plan\x1b[201~'], ran: `${AS_CLDY} fix it --permission-mode plan`, command: 'cldy --permission-mode plan' },
    'words in another order, 2': { keys: ['\x1b[200~cldy "fix it" --permission-mode plan\x1b[201~'], ran: `${AS_CLDY} fix it --permission-mode plan`, saved: 'cldy', command: 'cldy --permission-mode plan' },
    'words in another order, 3': { keys: ['\x1b[200~cldy --add-dir /w note --permission-mode plan\x1b[201~'], ran: `${AS_CLDY} --add-dir /w note --permission-mode plan`, command: 'claude' },
    'words in another order, 4': { keys: ['\x1b[200~cldy --permission-mode acceptEdits "fix it" --permission-mode plan\x1b[201~'], ran: `${AS_CLDY} --permission-mode acceptEdits fix it --permission-mode plan`, command: 'cldy --permission-mode acceptEdits --permission-mode plan' },
    'an option, then its first words': { keys: ['\x1b[200~cldy --permission-mode plan "fix - it"\x1b[201~'], ran: `${AS_CLDY} --permission-mode plan fix - it`, command: 'cldy --permission-mode plan' },
    'its first words behind the saved alias': { ran: `${AS_CLDY} fix - it`, saved: 'cldy', command: 'cldy' },
    'an option with a long value': { keys: [`\x1b[200~cd one && cldy --name token=${'a1'.repeat(12)}\x1b[201~`], ran: `${AS_CLDY} --name token=${'a1'.repeat(12)}`, command: 'claude' },
    'a separator inside quotes, then a pipe': { keys: ['\x1b[200~echo "x; cldy --name made-up" | cat\x1b[201~'], ran: `${AS_CLDY} --name made-up`, command: 'claude' }
}

for (const [name, { keys = [], ran, saved, command }] of Object.entries(REOPENED)) {
    test(`T1517 is opened again with: ${name}`, () => {
        const tracker = newTracker()
        tracker.setAliases({ cldy: AS_CLDY, cld: 'claude', cldx: 'cld --dangerously-skip-permissions --model opus', loop: 'pool', pool: 'loop', stand: '/w/bin/claude' })
        for (const key of [...keys, '\r']) {
            if (key === TAKEN_OVER) tracker.noteTakenOver('t')
            else if (key in PRINTED) tracker.noteOutput('t', PRINTED[key])
            else tracker.processInput('t', key, (start) => tracker.noteClaudeLine('t', start, true))
        }
        expect(tracker.commandOfFoundClaude('t', { startedAt: Date.now(), argv: ran, sameProcess: false }, saved)).toBe(command)
    })
}
