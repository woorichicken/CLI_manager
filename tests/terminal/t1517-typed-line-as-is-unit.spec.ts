import { expect, test } from '@playwright/test'
import { CLISessionTracker } from '../../src/main/CLISessionTracker'

/**
 * T1517 — A line that starts an agent is typed anew with its session id only when the app saw all of it. One with a
 * letter outside ASCII, a completion or an editing key goes to the shell as it was typed, and what is kept for a restart
 * is the agent's command without the commands before it.
 */
const SESSION = / --session-id [0-9a-f-]{36}\r$/

function type(tracker: CLISessionTracker, keys: string[]): { rewritten: string | null; kept: string | null } {
    let rewritten: string | null = null
    let kept: string | null = null
    tracker.onCodexStarted = (_id, line) => { kept = line }
    tracker.onSessionDetected = (info) => { kept = info.baseCommand }
    for (const key of keys) tracker.processInput('t', key, (data) => { if (data !== '\x15') rewritten = data })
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
    'after an arrow': [['\x1b[A', '\x1b[B', ...'cldy --model opus'], 'cldy --model opus'],
    'after Ctrl+U': [[...'cd 작업', '\x15', ...'cd one && claude'], 'cd one && claude'],
    'after Ctrl+C': [[...'cd 작업', '\x03', ...'cd one && claude'], 'cd one && claude'],
    'after a Korean line was sent': [[...'echo 작업', '\r', ...'cd one && claude'], 'cd one && claude'],
    'after a line sent in one piece': [['작업', 'ls\r', ...'cd one && claude'], 'cd one && claude'],
    'after a program ended with Ctrl+D': [['\x1b[A', '\x1b[B', '\x04', '\x04', ...'cd one && claude'], 'cd one && claude'],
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
    'a completed name before it': [[...'cd pro', '\t', ...'&& codex'], 'codex'],
    'a recalled command before it': [['\x1b[A', ...' && cd two; codex'], 'codex'],
    'a pasted command before it': [['\x1b[200~cd one\x1b[201~', ...' && cd two && codex'], 'codex']
}

for (const [name, [keys, line]] of Object.entries(CODEX)) {
    test(`T1517 what is kept of a line that starts Codex: ${name}`, () => {
        expect(type(newTracker(), [...keys, '\r'])).toEqual({ rewritten: null, kept: line })
    })
}
