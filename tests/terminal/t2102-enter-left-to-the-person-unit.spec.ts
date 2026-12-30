import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import type { WebSocket } from 'ws'
import { handleTerminalSocket } from '../../src/main/phone/phoneSockets'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TerminalManager } from './fixtures/terminal-manager'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()

const ID = 'target'
const TEXT = 'continue the work'
const guarded = { refuseDraft: true }

const left = { submitted: false }
const question = [' Bash command', '   echo hello', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend']

function setup(during: string[] | (() => void), screen: 'normal' | 'menu' | 'unread' | 'startup' = 'normal', delay: { echo?: number; enter?: number; letter?: number } = {}, foldsPastes = false) {
    const terminals = new TerminalManager()
    const writes: string[] = []
    const submitted: string[] = []
    let draft = ''
    let prompt = ''
    let cursor = 0
    let menu = false
    const rule = '─'.repeat(90)
    const draw = () => {
        const shown = foldsPastes && prompt.includes('\n') ? draft.replace(prompt, `[Pasted text #1 +${prompt.split('\n').length - 1} lines]`) : draft
        const rows = menu ? question : [rule, ...shown.split('\n').map((line, i) => (i ? '  ' : '❯ ') + line), rule]
        terminals.events.emit('output', ID, '\x1b[?2004h\x1b[2J\x1b[H' + (screen === 'unread' && writes.length ? '' : rows.join('\r\n')))
    }
    terminals['terminals'].set(ID, {
        write(data: string) {
            writes.push(data)
            const isPrompt = writes.length === 1
            if (menu) {
                if (data === '\r' || data === '1') menu = false
            } else if (data === '\x1b\r') draft += '\n'
            else if (data === '\r') {
                if (draft.endsWith('\\')) draft = draft.slice(0, -1) + '\n'
                else if (draft) {
                    submitted.push(draft)
                    draft = ''
                    cursor = 0
                }
            } else if (data === '\x15') {
                draft = ''
                cursor = 0
            } else if (data === '\x01') cursor = 0
            else if (data === '\x1b[C') cursor++
            else if (data === '\x7f' && cursor) {
                draft = draft.slice(0, cursor - 1) + draft.slice(cursor)
                cursor--
            } else {
                const part = data.replace(/^\x1b\[(?:200~|[AI])/, '').replace(/\x1b\[201~$/, '').replace(/\r/g, '\n')
                if (/^[^\x00-\x1f\x7f]/.test(part)) {
                    draft = draft.slice(0, cursor) + part + draft.slice(cursor)
                    cursor += part.length
                }
            }
            if (isPrompt) prompt = draft
            if (isPrompt && screen === 'menu') menu = true
            const wait = data === '\r' ? delay.enter : data === 'x' ? delay.letter ?? delay.echo : delay.echo
            if (wait) setTimeout(draw, wait)
            else draw()
            if (!isPrompt) return
            if (typeof during === 'function') return during()
            for (const input of during) terminals.writeInput(ID, input, screen === 'startup' ? 'startup' : 'direct')
        }
    })
    const mirror = new TerminalMirror(terminals)
    terminals.events.emit('created', ID, 100, 30)
    draw()
    const session = { id: ID, name: ID, cliToolName: 'claude', cwd: '/' }
    const service = new ControlApiService({
        store: { get: (key: string) => key === 'workspaces' ? [{ id: 'w', path: '/', sessions: [session] }] : undefined, set() {} },
        terminals, mirror, broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} }
    } as unknown as ControlApiDeps)
    return { terminals, writes, submitted, draft: () => draft, ask: () => { menu = true; draw() }, send: (options: object) => service.sendInput(ID, { text: TEXT, ...options }) }
}

for (const [name, key] of [['letter', 'x'], ['paste', '\x1b[200~한글\x1b[201~'], ['multiline paste', '\x1b[200~가\r나\r\x1b[201~'], ['letter after arrow', '\x1b[A가'], ['key after focus', '\x1b[Ix']]) {
    test('T2102 leaves Enter to the person after a ' + name, async () => {
        const { send, writes } = setup([key])
        await expect(send(guarded)).resolves.toMatchObject(left)
        expect(writes).toEqual([TEXT, key])
    })
}

test('T2102 also leaves an explicit Enter after unsubmitted text to the person', async () => {
    const { send, writes } = setup(['x'])
    await expect(send({ ...guarded, submit: false, keys: ['enter'] })).resolves.toMatchObject(left)
    expect(writes).toEqual([TEXT, 'x'])
})

for (const [name, options] of [['force', { ...guarded, force: true }], ['default', {}]] as const) {
    test('T2102 keeps the original Enter for ' + name, async () => {
        const { send, writes } = setup(['x'])
        await send(options)
        expect(writes).toEqual([TEXT, 'x', '\r'])
    })
}

for (const [name, reports] of [
    ['mouse', ['\x1b[<64;2;3M', '\x1b[<0;2;3M', '\x1b[<32;3;4M', '\x1b[<0;3;4m', '\x1b[M !!', '\x1b[32;1;1M']],
    ['wheel and arrow keys', ['\x1b[A', '\x1b[B\x1b[B', '\x1bOC', '\x1b[1;5D']],
    ['navigation and control keys', ['\x1b[5~', '\x1b[H', '\x1b[Z', '\x1b', '\x7f', '\x03']],
    ['focus', ['\x1b[I', '\x1b[O']],
    ['terminal replies', ['\x1b[?1;2c', '\x1b[1;2R', '\x1b[0n\x1b[?25;1$y', '\x1b]10;rgb:ff/ff/ff\x07']]
] as const) {
    test('T2102 sends Enter after ' + name, async () => {
        const { send, writes } = setup([...reports])
        await send(guarded)
        expect(writes).toEqual([TEXT, ...reports, '\r'])
    })
}

for (const options of [{}, { submit: false, keys: ['enter'] }]) {
    const mode = options.keys ? 'explicit' : 'automatic'
    for (const [name, keys, screen, result] of [
        ['Option+Enter', ['\x1b\r'], 'normal', TEXT + '\n'],
        ['backslash and Enter', ['\\', '\r'], 'normal', TEXT + '\n'],
        ['a menu answer', ['\r'], 'menu', TEXT],
        ['arrows and a menu answer', ['\x1b[B', '\x1b[A', '\r'], 'menu', TEXT]
    ] as const) {
        test('T2102 keeps ' + mode + ' Enter after ' + name, async () => {
            const { send, writes, submitted } = setup([...keys], screen)
            expect((await send({ ...guarded, ...options })).submitted).not.toBe(false)
            expect(writes).toEqual([TEXT, ...keys, '\r'])
            expect(submitted).toEqual([result])
        })
    }
    for (const [name, keys, screen] of [
        ['a letter and Option+Enter', ['x', '\x1b\r'], 'normal'],
        ['a letter and escaped newline', ['x', '\\', '\r'], 'normal'],
        ['a letter and Enter in one write with the draft still visible', ['x\r'], 'normal']
    ] as const) {
        test('T2102 refuses ' + mode + ' Enter after ' + name, async () => {
            const { send, writes } = setup([...keys], screen)
            await expect(send({ ...guarded, ...options })).resolves.toMatchObject(left)
            expect(writes).toEqual([TEXT, ...keys])
        })
    }
}

for (const ms of [0, 120]) test('T2102 phone line arrives at ' + ms + 'ms and submits once', async () => {
    const replies: unknown[] = []
    const socket = Object.assign(new EventEmitter(), {
        OPEN: 1, readyState: 1, bufferedAmount: 0, close() {},
        send: (raw: string) => replies.push(JSON.parse(raw))
    })
    const { terminals, send, submitted } = setup(() => {
        setTimeout(() => socket.emit('message', JSON.stringify({ type: 'line', data: '한글', lineId: 7 })), ms)
    })
    terminals['attachedPtys'].set(ID, terminals['terminals'].get(ID))
    terminals.attachRemote = async () => ({ snapshot: '', cols: 100, rows: 30, detach() {} })
    handleTerminalSocket(socket as unknown as WebSocket, ID, 'drive', {
        terminals, recordPhoneInput() {}, subscribeConversation: () => () => {}, sessionExists: () => true
    }, () => true)
    try {
        const result = await send(guarded)
        if (ms === 0) expect(result.submitted).not.toBe(false)
        else {
            expect(result.submitted).toBe(false)
            expect(submitted).toEqual([])
        }
        await expect.poll(() => replies).toContainEqual({ type: 'accepted', lineId: 7 })
        expect(submitted).toEqual([TEXT + '한글'])
    } finally {
        socket.emit('close')
    }
})

test('T2102 head edit with Ctrl+A and three rights stays in the box', async () => {
    const h = setup(['\x01', '\x1b[C', '\x1b[C', '\x1b[C', 'Z'])
    await expect(h.send(guarded)).resolves.toMatchObject(left)
    expect(h.submitted).toEqual([])
    expect(h.draft()).toBe(TEXT.slice(0, 3) + 'Z' + TEXT.slice(3))
})

test('T2102 digit answer at 60ms leaves only the prompt for Enter', async () => {
    const h = setup(() => { setTimeout(() => h.terminals.writeInput(ID, '1'), 60) }, 'menu')
    expect((await h.send(guarded)).submitted).not.toBe(false)
    expect(h.writes).toEqual([TEXT, '1', '\r'])
    expect(h.submitted).toEqual([TEXT])
})

test('T2102 remaining keys follow a human submission in place of explicit Enter', async () => {
    const h = setup(['x', '\r'])
    await h.send({ ...guarded, submit: false, keys: ['enter', 'a', 'enter'] })
    expect(h.submitted).toEqual([TEXT + 'x', 'a'])
})

const LINES = 'first line\nsecond line\nthird line'
for (const [name, text, answer] of [
    ['a folded paste after a menu answered with Enter', LINES, ['\r']],
    ['a folded paste after a menu answered with words', LINES, ['use staging', '\r']],
    ['one line after a menu answered with words', TEXT, ['use staging', '\r']]
] as const) {
    test('T2102 submits ' + name, async () => {
        const h = setup(() => { setTimeout(() => { for (const input of answer) h.terminals.writeInput(ID, input) }, 60) }, 'menu', {}, true)
        expect((await h.send({ ...guarded, text })).submitted).not.toBe(false)
        expect(h.submitted).toEqual([text])
        expect(h.draft()).toBe('')
    })
}

for (const [name, text] of [['one line', TEXT], ['a folded paste', LINES]] as const) {
    test('T2102 refuses Enter while a letter stands with ' + name, async () => {
        const h = setup(['x'], 'normal', {}, true)
        await expect(h.send({ ...guarded, text })).resolves.toMatchObject(left)
        expect(h.submitted).toEqual([])
        expect(h.draft()).toBe(text + 'x')
    })
}

for (const options of [{ keys: ['a', 'enter'] }, { submit: false, keys: ['enter', 'a', 'enter'] }]) {
    const mode = options.submit === false ? 'explicit' : 'automatic'
    test('T2102 two folded pastes stop ' + mode + ' Enter and later keys', async () => {
        const second = '[Pasted text #2 +4 lines]'
        const h = setup([second], 'normal', {}, true)
        await expect(h.send({ ...guarded, ...options, text: LINES })).resolves.toMatchObject(left)
        expect(h.draft()).toBe(LINES + second)
        expect(h.writes).toHaveLength(2)
    })
    test('T2102 ends before a later edit after ' + mode + ' Enter is left to the person', async () => {
        const h = setup(() => {
            h.terminals.writeInput(ID, 'x')
            setTimeout(() => h.terminals.writeInput(ID, '\x7f'), 1_500)
        })
        await expect(h.send({ ...guarded, ...options })).resolves.toMatchObject(left)
        expect(h.writes).toEqual([TEXT, 'x'])
        expect(h.submitted).toEqual([])
    })
}

for (const key of ['\x1b[<64;2;3M', '\x1b[B', '\x1b[1;2R']) test('T2102 sends a prompt that names a folded paste after ' + JSON.stringify(key), async () => {
    const text = 'check that the [Pasted text #1 +3 lines] chip still shows'
    const h = setup([key])
    expect((await h.send({ ...guarded, text })).submitted).not.toBe(false)
    expect(h.submitted).toEqual([text])
})

test('T2102 a line sent after an erased backslash counts as sent', async () => {
    const h = setup(['x', '\\', '\x7f', '\r'])
    expect((await h.send(guarded)).submitted).not.toBe(false)
    expect(h.submitted).toEqual([TEXT + 'x'])
})

test('T2102 erased letter leaves only the prompt for explicit Enter', async () => {
    const h = setup(['x', '\x7f'])
    await h.send({ ...guarded, submit: false, keys: ['enter'] })
    expect(h.submitted).toEqual([TEXT])
})

test('T2102 a lone Enter of the person submits once', async () => {
    const h = setup(['\r'])
    expect((await h.send(guarded)).submitted).not.toBe(false)
    expect(h.submitted).toEqual([TEXT])
})

test('T2102 remaining keys follow a human submission in place of automatic Enter', async () => {
    const h = setup(['x', '\r'])
    await h.send({ ...guarded, keys: ['a', 'enter'] })
    expect(h.submitted).toEqual([TEXT + 'x', 'a'])
})

test('T2102 an edit of both ends still leaves Enter to the person', async () => {
    const h = setup(['Z', '\x01', '\x1b[C', '\x1b[C', 'Y'])
    await expect(h.send(guarded)).resolves.toMatchObject(left)
    expect(h.submitted).toEqual([])
})
