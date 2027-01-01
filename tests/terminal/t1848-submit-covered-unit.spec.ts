import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TerminalManager } from './fixtures/terminal-manager'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()

const ID = 'covered'
const WORDS = 'keep this draft'
const prompt = (name: string): string[] =>
    readFileSync(path.join(__dirname, 'fixtures/prompts', name + '.txt'), 'utf8').trimEnd().split('\n')
const recorded = (file: string, frame: string): string[] =>
    JSON.parse(readFileSync(path.join(__dirname, 'fixtures/opencode/2.5.1', file + '.json'), 'utf8')).screens[frame]
const menus = {
    claude: [prompt('claude-2.1.322-askuserquestion'), prompt('claude-2.1.312-permission')],
    codex: [prompt('codex-0.166-question-single'), prompt('codex-0.166-exec-approval')],
    opencode: [recorded('questions', 'colour'), recorded('permissions', 'first')]
}
type Agent = keyof typeof menus

/** The terminal keeps its draft. A question can cover it after the first Enter, before submission is confirmed. */
function session(agent: Agent, frame: (look: number, composer: (text: string) => string[]) => string[], record?: () => object, direct?: { look: number; data: string }, onAnotherMac?: { shows: () => string[]; person?: string }) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
    events.emit('created', ID, 160, 48)
    const show = (rows: string[]): void => void events.emit('output', ID, '\x1b[2J\x1b[H' + rows.join('\r\n'))
    const composer = (draft: string): string[] => {
        if (agent === 'codex') return ['› ' + draft, '', '  gpt-5.5-codex medium · ~/work\x1b[1;3H']
        if (agent === 'opencode') return ['┃  ' + draft, '┃', '┃  Build · Alpha Gold', '╹' + '▀'.repeat(90)]
        const rule = '─'.repeat(158)
        return [rule, '❯ ' + draft, rule, '  ? for shortcuts']
    }
    show(composer(''))
    const writes: string[] = []
    let draft = ''
    let looks = 0
    const manager = new TerminalManager()
    const terminals = (manager as unknown as { terminals: Map<string, unknown> }).terminals
    terminals.set(ID, { pid: 42, write: () => {} })
    const flush = mirror.flush.bind(mirror)
    mirror.flush = async (id) => {
        if (writes.includes('\r')) {
            ++looks
            if (direct?.look === looks) expect(manager.writeInput(ID, direct.data)).toBe(true)
            show(frame(looks, composer))
        }
        return flush(id)
    }
    const writeInput = (_id: string, data: string): true => {
        writes.push(data)
        if (data !== '\r') {
            draft += data
            show(composer(draft))
        }
        return true
    }
    const quiet = new Proxy({}, { get: () => () => false })
    const session = { id: ID, name: 'S', cliToolName: agent, cliSessionId: 'current', ...(onAnotherMac ? { remote: { host: 'mini', command: agent, via: 'daemon' } } : {}) }
    const api = new ControlApiService({
        store: { get: (key: string) => key === 'workspaces' ? [{ id: 'w', name: 'W', path: '/w', sessions: [session] }] : undefined, set: () => {} },
        terminals: {
            events, hasTerminal: () => true, hasChildProcess: () => true, attachedPty: () => null, writeInput,
            personTypedSince: manager.personTypedSince.bind(manager),
            noticeInterruptedSince: manager.noticeInterruptedSince.bind(manager),
            mouseButtonSince: manager.mouseButtonSince.bind(manager),
            foregroundBotProcess: async () => '42', foregroundProgram: async () => '42', foregroundReader: async () => 'program',
            arrivedAtHost: () => onAnotherMac ? (async () => {
                show(onAnotherMac.shows())
                await flush(ID)
                if (onAnotherMac.person) expect(manager.writeInput(ID, onAnotherMac.person)).toBe(true)
                return true
            })() : null
        },
        conversationSnapshot: record, mirror, broadcast: () => {}, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet
    } as unknown as ControlApiDeps)
    const uncover = async () => {
        show(composer(draft))
        await flush(ID)
        return (agent === 'claude' ? mirror.inputBox(ID) : agent === 'codex' ? mirror.codexInput(ID) : mirror.opencodeInput(ID))?.typed
    }
    return { api, mirror, writes, uncover }
}

const unknown = { code: 'outcome_unknown', details: { written: true } }

for (const agent of ['claude', 'codex', 'opencode'] as const) {
    for (const [which, menu] of menus[agent].entries()) {
        test(`T1848 ${agent} draft covered after Enter by a ${which ? 'permission request' : 'question'}`, async () => {
            const run = session(agent, () => menu)
            const result = await (which ? run.api.sendInput(ID, { text: WORDS, client: 't1848' }) : run.api.typeForChat(ID, WORDS))
                .catch((error: unknown) => error)
            expect(run.mirror.showsAwaitingInput(ID)).toBe(true)
            expect(run.writes).toEqual([WORDS, '\r'])
            expect(await run.uncover()).toBe(WORDS)
            expect(result).toMatchObject(unknown)
        })
    }
    test(`T1849 ${agent} a question replaces the draft just as Enter would be retried`, async () => {
        const now = Date.now
        const run = session(agent, (look, composer) => {
            if (look > 1) return menus[agent][0]
            Date.now = () => now() + 10_000
            return composer(WORDS)
        })
        try {
            await expect(run.api.typeForChat(ID, WORDS)).rejects.toMatchObject(unknown)
        } finally {
            Date.now = now
        }
        expect(run.writes).toEqual([WORDS, '\r'])
        expect(await run.uncover()).toBe(WORDS)
    })
}

test('T1849 OpenCode never draws an input again after Enter', async () => {
    const run = session('opencode', () => [])
    await expect(run.api.typeForChat(ID, WORDS)).rejects.toMatchObject(unknown)
    expect(run.writes).toEqual([WORDS, '\r'])
})

test('T1849 OpenCode twice showed an empty composer before the question', async () => {
    const run = session('opencode', (look, composer) => look <= 2 ? composer('') : menus.opencode[0])
    expect(await run.api.typeForChat(ID, WORDS)).toBe(true)
    expect(run.writes).toEqual([WORDS, '\r'])
})

for (const [text, displayed] of [
    ['end @gold-pr', 'end @gold-probe'],
    ['end @gold-probe', 'end @gold-probe'],
    ['/mod', '/models Switch model ┃ /mod'],
    ['keep this draft', 'this draft'],
    ['first words that scroll out of a small input', 'out of a small input plus more']
]) {
    test(`T1849 OpenCode does not confirm or retry ${text} when the input shows ${displayed}`, async () => {
        const run = session('opencode', (_look, composer) => composer(displayed))
        await expect(run.api.typeForChat(ID, text)).rejects.toMatchObject(unknown)
        expect(run.writes).toEqual([text, '\r'])
    })
}

for (const text of [WORDS, 'read @notes.txt first']) {
    test(`T1874 OpenCode sent ${text} when the input holds only the next draft`, async () => {
        const run = session('opencode', (_look, composer) => composer('a different draft'))
        expect(await run.api.typeForChat(ID, text)).toBe(true)
        expect(run.writes).toEqual([text, '\r'])
        expect(await run.mirror.flush(ID)).not.toBe(false)
        expect(run.mirror.opencodeInput(ID)?.typed).toBe('a different draft')
    })
}

test('T1849 OpenCode changes the draft between the deadline and the final Enter check', async () => {
    const now = Date.now
    const run = session('opencode', (look, composer) => {
        if (look === 1) Date.now = () => now() + 10_000
        return composer(look <= 2 ? WORDS : WORDS + ' plus a human edit')
    })
    try {
        await expect(run.api.typeForChat(ID, WORDS)).rejects.toMatchObject(unknown)
    } finally {
        Date.now = now
    }
    expect(run.mirror.opencodeInput(ID)?.typed).toContain('human edit')
    expect(run.writes).toEqual([WORDS, '\r'])
})

for (const agent of ['claude', 'codex', 'opencode'] as const) {
    test('T1856 ' + agent + ' confirms only a new matching local user turn after Enter', async () => {
        const now = Date.now
        const start = now()
        try {
            for (const evidence of ['old', 'other chat', 'remote', 'other text', 'assistant', 'future', 'exact']) {
                Date.now = () => start
                const run = session(agent, () => menus[agent][1], async () => {
                    Date.now = () => start + 10
                    return {
                        agent, conversationId: evidence === 'other chat' ? 'previous' : 'current',
                        remoteHost: evidence === 'remote' ? 'remote' : undefined,
                        turns: [{
                            role: evidence === 'assistant' ? 'assistant' : 'user',
                            ts: new Date(start + (evidence === 'old' ? -10 : evidence === 'future' ? 20 : 5)).toISOString(),
                            parts: [{ kind: 'text', text: evidence === 'other text' ? WORDS + ' extra' : WORDS }]
                        }]
                    }
                })
                const submission = run.api.typeForChat(ID, WORDS)
                if (evidence === 'exact') await expect(submission).resolves.toBe(true)
                else await expect(submission).rejects.toMatchObject(unknown)
                expect(run.writes).toEqual([WORDS, '\r'])
            }
        } finally {
            Date.now = now
        }
    })
}

test('T1865 OpenCode returns the exact unmatched command to Chat without retrying Enter', async () => {
    const frame = recorded('menu', 'invalid').map(row => row.replace('No matching commands', '\x1b[2mNo matching commands\x1b[0m'))
    const run = session('opencode', () => frame)
    const sent = await run.api.typeForChat(ID, '/gold-probe')
    expect(run.mirror.opencodeInput(ID)?.unmatchedCommand).toBe('/gold-probe')
    expect(sent).toBe(false)
    expect(run.writes).toEqual(['/gold-probe', '\r'])
    const edited = session('opencode', () => recorded('menu', 'invalid'))
    await expect(edited.api.typeForChat(ID, '/gold')).rejects.toMatchObject(unknown)
    expect(edited.writes).toEqual(['/gold', '\r'])
})

test('T1865 a question covering a mention accepts only the submitted text with its separator', async () => {
    const text = 'read @notes.txt'
    const now = Date.now
    const start = now()
    try {
        for (const suffix of ['', ' ']) {
            Date.now = () => start
            const run = session('opencode', () => menus.opencode[0], async () => {
                Date.now = () => start + 10
                return {
                    agent: 'opencode', conversationId: 'current',
                    turns: [{ role: 'user', ts: new Date(start + 5).toISOString(), parts: [{ kind: 'text', text: text + suffix }] }]
                }
            })
            run.mirror.bracketedPaste = () => true
            const result = run.api.typeForChat(ID, text)
            if (suffix) await expect(result).resolves.toBe(true)
            else await expect(result).rejects.toMatchObject(unknown)
            expect(run.writes).toEqual(['\x1b[200~' + text + ' \x1b[201~', '\r'])
        }
    } finally {
        Date.now = now
    }
})

test('T1865 an empty OpenCode shell command cannot send even a following key or a loop prompt', async () => {
    const run = session('opencode', () => [])
    const error = { code: 'bad_request', details: { written: false } }
    await expect(run.api.sendInput(ID, { text: '! ', submit: false, force: true, keys: ['enter'], client: 't1865' })).rejects.toMatchObject(error)
    await expect(run.api.typeIntoLoop(ID, '!\t', 'opencode')).rejects.toMatchObject(error)
    expect(run.writes).toEqual([])
})

for (const word of ['/goldreview', '/goldrev']) {
    test('T1868 one more Enter for a closed menu and the completed ' + word, async () => {
        const run: ReturnType<typeof session> = session('opencode', (_, composer) => composer(run.writes.length < 3 ? '/goldreview' : ''))
        expect(await run.api.typeForChat(ID, word)).toBe(true)
        expect(run.writes).toEqual([word, '\r', '\r'])
    })
}

test('T1868 a completed word still there after two Enters never receives a third', async () => {
    const run = session('opencode', (_, composer) => composer('/goldreview'))
    await expect(run.api.typeForChat(ID, '/goldrev')).rejects.toMatchObject(unknown)
    expect(run.writes).toEqual(['/goldrev', '\r', '\r'])
})

test('T1868 a person can edit and restore the same command before Enter', async () => {
    const run = session('opencode', (_, composer) => composer('/goldreview'), undefined, { look: 2, data: 'x\x7f' })
    await expect(run.api.typeForChat(ID, '/goldrev')).rejects.toMatchObject(unknown)
    expect(run.writes).toEqual(['/goldrev', '\r'])
})

for (const change of ['question', 'permission', 'edited', 'another command', 'menu', 'blank', 'lost screen']) {
    test('T1868 withhold the second Enter when the last look shows ' + change, async () => {
        const run = session('opencode', (look, composer) => {
            if (look === 1) return composer('/goldreview')
            switch (change) {
                case 'question': return menus.opencode[0]
                case 'permission': return menus.opencode[1]
                case 'edited': return composer('/goldreview other')
                case 'another command': return composer('/goldreview2')
                case 'menu': return ['┃\x1b[2m /goldreview  Example  ┃\x1b[0m', ...composer('/goldreview')]
                case 'blank': return composer('')
                default: return []
            }
        })
        const submitted = run.api.typeForChat(ID, '/goldrev')
        if (change === 'blank') expect(await submitted).toBe(true)
        else await expect(submitted).rejects.toMatchObject(unknown)
        expect(run.writes).toEqual(['/goldrev', '\r'])
    })
}

for (const text of ['/find', '/btw argument', '/']) {
    test('T1868 a bare /btw left by ' + text + ' is not a completion of the original word', async () => {
        const run = session('opencode', (_, composer) => composer('/btw'))
        await expect(run.api.typeForChat(ID, text)).rejects.toMatchObject(unknown)
        expect(run.writes).toEqual([text, '\r'])
    })
}

for (const text of ['/etc/hosts', '/tmp/build.log', '/api/users', '/ops/rotate']) {
    test('T1878 first Enter clears ' + text + ' during confirmation', async () => {
        const run = session('opencode', (look, composer) => composer(look === 1 ? text : ''))
        expect(await run.api.typeForChat(ID, text)).toBe(true)
        expect(run.writes).toEqual([text, '\r'])
    })
}

test('T1878 one empty read before a redraw does not confirm submission', async () => {
    const run = session('opencode', (look, composer) => look > 2 ? [] : composer(look === 1 ? '/ops/rotate' : ''))
    await expect(run.api.typeForChat(ID, '/ops/rotate')).rejects.toMatchObject(unknown)
    expect(run.writes).toEqual(['/ops/rotate', '\r'])
})

for (const text of ['/rot', '/rotate']) {
    test('T1878 nested completion of ' + text + ' after a delayed screen receives one more Enter', async () => {
        const run: ReturnType<typeof session> = session('opencode', (look, composer) =>
            composer(look < 7 || run.writes.length === 3 ? '' : '/ops/rotate'))
        expect(await run.api.typeIntoLoop(ID, text, 'opencode')).toBe('submitted')
        expect(run.writes).toEqual([text, '\r', '\r'])
    })
}

for (const [text, next] of [['/rot', '/ops/other/rotation/end'], ['/rotate', '/ops/prerotate'], ['/GOLDREVIEW', '/goldreview'], ['/undo', 'unrelated']]) {
    test('T1878 leave ' + next + ' alone after ' + text, async () => {
        const run = session('opencode', (_, composer) => composer(next))
        await expect(run.api.typeForChat(ID, text)).rejects.toMatchObject(unknown)
        expect(run.writes).toEqual([text, '\r'])
    })
}

// Captures omit blank rows. Restore the gap between the revert panel and composer.
const undoFrame = () => recorded('screen-und', 'after').flatMap(row => row.includes('/redo to restore') ? [row, ''] : [row])

for (const person of [false, true]) {
    test('T1878 /undo with a recorded revert and person input ' + person, async () => {
        const run = session('opencode', undoFrame, undefined, person ? { look: 1, data: 'x' } : undefined)
        const result = run.api.typeForChat(ID, '/undo')
        if (person) await expect(result).rejects.toMatchObject(unknown)
        else expect(await result).toBe(true)
        expect(run.writes).toEqual(['/undo', '\r'])
    })
}

for (const person of [undefined, 'x']) {
    test('T1878 /undo on another Mac, reverted there before that Mac answers, and person input ' + !!person, async () => {
        const run = session('opencode', undoFrame, undefined, undefined, { shows: undoFrame, person })
        const result = run.api.typeForChat(ID, '/undo')
        if (person) await expect(result).rejects.toMatchObject(unknown)
        else expect(await result).toBe(true)
        expect(run.writes).toEqual(['/undo', '\r'])
    })
}

test('T1878 never resubmit a restored /undo even if it matches the original command', async () => {
    const frame = undoFrame().map(row => row.replace('first-message', '/undo'))
    const run = session('opencode', () => frame)
    await expect(run.api.typeForChat(ID, '/undo')).rejects.toMatchObject(unknown)
    expect(run.writes).toEqual(['/undo', '\r'])
})

for (const route of ['Chat', 'API', 'loop']) {
    test('T1872 ' + route + ' withholds the final Enter before a person’s edit has echoed', async () => {
        const run: ReturnType<typeof session> = session('opencode', (_, composer) =>
            composer(run.writes.length < 3 ? '/goldreview' : ''), undefined, { look: 3, data: 'keep' })
        const text = '/goldreview'
        if (route === 'loop') expect(await run.api.typeIntoLoop(ID, text, 'opencode')).toBe('unknown')
        else await expect(route === 'Chat' ? run.api.typeForChat(ID, text)
            : run.api.sendInput(ID, { text, client: 't1872' })).rejects.toMatchObject(unknown)
        expect(run.writes).toEqual([text, '\r'])
    })
}

test('T1872 a direct clear is not evidence of submission', async () => {
    const run = session('opencode', (look, composer) => composer(look === 1 ? '/goldreview' : ''),
        undefined, { look: 2, data: '\x03' })
    await expect(run.api.typeForChat(ID, '/goldreview')).rejects.toMatchObject(unknown)
    expect(run.writes).toEqual(['/goldreview', '\r'])
})

for (const data of ['\x1b[?1;2c', '\x1b[<65;9;3M', '\x1b[<35;9;3M', '\x1b[<32;9;3M', '\x1b[Ma)#']) {
    test('T1872 terminal report does not interrupt a command ' + JSON.stringify(data), async () => {
        const run: ReturnType<typeof session> = session('opencode', (_, composer) =>
            composer(run.writes.length < 3 ? '/goldreview' : ''), undefined, { look: 2, data })
        expect(await run.api.typeForChat(ID, '/goldreview')).toBe(true)
        expect(run.writes).toEqual(['/goldreview', '\r', '\r'])
    })
}

// SGR, the default encoding and urxvt's; the last is a press with Shift held, sent together with a move.
const buttons = ['\x1b[<0;9;3M', '\x1b[<0;9;3m', '\x1b[<2;9;3M', '\x1b[M )#', '\x1b[M#)#', '\x1b[32;9;3M', '\x1b[<35;9;3M\x1b[<4;9;3M']
for (const data of buttons) {
    test('T1876 a mouse button after Enter withholds the next one ' + JSON.stringify(data), async () => {
        for (const route of ['Chat', 'API', 'loop']) {
            const run = session('opencode', (_, composer) => composer('/goldreview'), undefined, { look: 2, data })
            const text = '/goldreview'
            if (route === 'loop') expect(await run.api.typeIntoLoop(ID, text, 'opencode')).toBe('unknown')
            else await expect(route === 'Chat' ? run.api.typeForChat(ID, text)
                : run.api.sendInput(ID, { text, client: 't1876' })).rejects.toMatchObject(unknown)
            expect(run.writes).toEqual([text, '\r'])
        }
    })
}

test('T1876 a mouse button withholds the retry of plain words too', async () => {
    const run = session('opencode', (_, composer) => composer(WORDS), undefined, { look: 2, data: buttons[1] })
    await expect(run.api.typeForChat(ID, WORDS)).rejects.toMatchObject(unknown)
    expect(run.writes).toEqual([WORDS, '\r'])
})

for (const text of ['/etc/hosts', WORDS]) {
    test('T1876 a mouse button does not undo the confirmation of ' + text, async () => {
        const run = session('opencode', (look, composer) => composer(look < 2 ? text : ''), undefined, { look: 1, data: buttons[1] })
        expect(await run.api.typeForChat(ID, text)).toBe(true)
        expect(run.writes).toEqual([text, '\r'])
    })
}

test('T1876 mouse buttons are recorded apart from typing', () => {
    const manager = new TerminalManager()
    const terminals = (manager as unknown as { terminals: Map<string, unknown> }).terminals
    terminals.set(ID, { pid: 42, write: () => {} })
    const seen = (data: string, source?: 'control') => {
        const since = performance.now()
        manager.writeInput(ID, data, source)
        const result = [manager.mouseButtonSince(ID, since), manager.noticeInterruptedSince(ID, since)]
        // the clock can stand still between two writes
        while (performance.now() <= since) { /* next tick */ }
        return result
    }
    for (const data of buttons) expect(seen(data), JSON.stringify(data)).toEqual([true, false])
    for (const data of ['\x1b[<64;9;3M', '\x1b[<65;9;3M', '\x1b[<35;9;3M', '\x1b[<32;9;3M', '\x1b[M`)#', '\x1b[M@)#', '\x1b[?1;2c', '\x1b[I']) {
        expect(seen(data), JSON.stringify(data)).toEqual([false, false])
    }
    expect(seen('k')).toEqual([false, true])
    expect(seen(buttons[0], 'control')).toEqual([false, false])
})
