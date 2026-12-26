import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { BotService } from '../../src/main/BotService'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'

const ID = 's'
const CLIENT = 't1608'
const RULE = '─'.repeat(98)
const line = (length: number) => '[Notice · test] '.padEnd(length, 'x')
const pasted = (text: string) => '\x1b[200~' + text + '\x1b[201~'
type Agent = 'codex' | 'claude' | 'shell'
interface Options {
    agent?: Agent
    paste?: boolean
    identity?: 'explicit' | 'pending' | 'stored'
    bot?: boolean
    fold?: 'chars' | 'characters' | 'claude'
    scenario?: 'stale' | 'edit' | 'editAfterEnter' | 'clipped' | 'clippedAfterEnter' | 'lostEnter' | 'keep' | 'personKey' | 'absorbedEnter'
    draft?: string
}

/** Only the program at the other end of the PTY is simulated. It can redraw a fold in history or leave it in the composer. */
async function session({ agent = 'codex', paste = true, identity = 'stored', bot, fold, scenario, draft = '' }: Options = {}) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
    events.emit('created', ID, 100, 40)
    const draw = (text: string, history = '• Ready') => {
        const wrapped = text.match(/.{1,90}/g) ?? ['']
        const rows = wrapped.map((row, i) => (i ? '  ' : agent === 'claude' ? '❯ ' : '› ') + row)
        const screen = agent === 'shell' ? ['me@mac work % ' + text]
            : agent === 'claude' ? [history, '', RULE, ...rows, RULE, '  ⏵⏵ accept edits on']
            : [history, '', RULE, ...(text ? rows : ['› \x1b[2mAsk Codex to do anything\x1b[0m']), RULE, '  gpt-5.5-codex medium · ~/work\x1b[4;3H']
        events.emit('output', ID, '\x1b[2J\x1b[H' + screen.join('\r\n'))
    }
    if (paste) events.emit('output', ID, '\x1b[?2004h')
    draw(draft)
    await mirror.flush(ID)
    expect(mirror.bracketedPaste(ID)).toBe(paste)
    const writes: string[] = []
    let shown = draft
    let personTyped = false
    let enters = 0
    const clip = () => events.emit('output', ID, '\x1b[2J\x1b[H  ' + shown.slice(-60) + '\r\n' + RULE)
    const writeInput = (_id: string, data: string): true => {
        writes.push(data)
        if (data === '\r') {
            enters++
            if (scenario === 'absorbedEnter') draw('[Pasted Content 1501 chars]')
            else if (scenario === 'editAfterEnter') draw(shown + '!')
            else if (scenario === 'clippedAfterEnter') clip()
            else if (scenario !== 'keep' && !(scenario === 'lostEnter' && enters === 1)) draw('', fold ? '› ' + shown : '• Ready')
        } else if (scenario !== 'stale') {
            const text = data.replace(/\x1b\[20[01]~/g, '')
            shown = fold === 'claude' ? '[Pasted text #1]' : fold ? '[Pasted Content ' + text.length + ' ' + fold + ']' : text
            // A key may arrive before its echo. Conversely, the echo alone must suffice to protect an edit.
            personTyped = scenario === 'personKey'
            if (scenario === 'clipped') clip()
            else draw(scenario === 'edit' ? shown + '!' : shown)
        }
        return true
    }
    const root = test.info().outputPath('bots')
    const home = join(root, 'keeper')
    const tool = agent === 'shell' ? undefined : agent
    const stored = {
        id: ID, name: 'S', cliToolName: identity === 'stored' ? tool : undefined,
        ...(bot ? { bot: 'keeper', initialCommand: agent, role: 'lead', aiControl: { client: CLIENT, since: 1000 } } : {})
    }
    const quiet = new Proxy({}, { get: () => () => false })
    const api: ControlApiService = new ControlApiService({
        store: { get: (key: string) => key === 'workspaces' ? [{ id: 'w', name: 'W', path: home, sessions: [stored] }] : undefined, set: () => {} },
        terminals: {
            events, hasTerminal: () => true, hasChildProcess: () => true, attachedPty: () => null, writeInput,
            foregroundProgram: async () => tool ? '42' : null, foregroundReader: async () => tool ? 'program' : 'shell',
            foregroundBotProcess: async () => tool ? '42:1' : { shellSince: 0 }, personTypedSince: () => personTyped
        },
        mirror, broadcast: () => {}, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: quiet,
        remoteHosts: () => [], noteApiInput: () => {}, pendingAgent: () => identity === 'pending' ? tool : undefined,
        bots: () => bots
    } as unknown as ControlApiDeps)
    class MemoryBots extends BotService {
        override exists(name: string): boolean { return name === 'keeper' }
    }
    const bots = new MemoryBots({
        root: () => root, sessions: () => [{ ...stored, workspacePath: home }], exited: () => false,
        itemCounts: () => ({ open: 0, needsYou: 0 }), assign: () => {}, close: () => {},
        open: async () => { throw new Error('expected a live bot') }, resumeCommand: async () => 'codex',
        send: async (id, text, client, caller, guard) => {
            const sent = await api.sendInput(id, { text, submit: true, client, caller, refuseDraft: true, botPreamble: true, ...guard })
            return sent.submitted !== false
        }
    })
    const chat = new ConversationService({
        session: () => ({ name: 'S', cliToolName: tool, cliSessionId: 'c-1' }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror, hasTerminal: () => true, writeInput, attachedPty: () => null, agentProcess: async () => '42', agentAgeSeconds: async () => null,
        type: api.typeForChat.bind(api), onChange: () => {}
    } as unknown as ConstructorParameters<typeof ConversationService>[0])
    return { api, chat, writes, mirror }
}

for (const length of [199, 200, 900, 1500, 3000]) {
    test('T1608 Codex /input, ' + length + ' characters sent once', async () => {
        const text = line(length)
        const { api, writes } = await session({ fold: length >= 1500 ? 'chars' : undefined })
        expect((await api.sendInput(ID, { text, client: CLIENT })).submitted).not.toBe(false)
        expect(writes).toEqual([length >= 200 ? pasted(text) : text, '\r'])
    })
}

for (const agent of ['claude', 'shell', 'codex'] as const) {
    test('T1608 plain input for ' + (agent === 'codex' ? 'Codex without bracketed paste' : agent), async () => {
        const text = line(900)
        const { api, writes } = await session({ agent, paste: agent !== 'codex' })
        await api.sendInput(ID, { text, client: CLIENT })
        expect(writes).toEqual([text, '\r'])
    })
}

test('T1608 /input while the Codex conversation is still being found', async () => {
    const text = line(200)
    const { api, writes } = await session({ identity: 'pending' })
    await api.sendInput(ID, { text, client: CLIENT })
    expect(writes).toEqual([pasted(text), '\r'])
})

for (const sender of ['Chat', 'notice', 'loop'] as const) {
    test('T1608 ' + sender + ' supplies Codex before its name is stored', async () => {
        const text = line(1500)
        const { api, chat, writes } = await session({ identity: 'explicit', fold: 'characters' })
        if (sender === 'loop') expect(await api.typeIntoLoop(ID, text, 'codex')).toBe('submitted')
        else if (sender === 'Chat') expect(await chat.send(ID, text)).toMatchObject({ status: 'sent' })
        else expect(await chat.deliverNotice(ID, text, 0)).toEqual({ status: 'sent' })
        expect(writes).toEqual([pasted(text), '\r'])
    })
}

for (const source of ['wake', 'Autocron'] as const) {
    test('T1608 ' + source + ' into a running Codex bot accepts the folded paste', async () => {
        const { api, writes } = await session({ bot: true, fold: 'chars' })
        const text = line(1500)
        if (source === 'wake') expect(await api.wakeBot('keeper', text, { client: CLIENT })).toMatchObject({ status: 'typed', promptSent: true })
        else expect(await api.sendExpectedCron({
            bot: 'keeper', sessionId: ID, controlledBy: CLIENT, connectedAt: new Date(1000).toISOString(), updatedAt: 1000, lastRunId: 'last'
        }, text, () => {})).toBe(true)
        expect(writes).toEqual([pasted(text), '\r'])
    })
}

// Independent in-memory terminals share the real confirmation interval, without changing clocks or retry deadlines.
for (const agent of ['codex', 'claude'] as const) {
    test('T1608 ' + agent + ' notice checks the whole composer before each Enter and requires proof of submission', async () => {
        test.setTimeout(30_000)
        const rows = [
            ['stale', 0], ['edit', 0], ['editAfterEnter', 1], ['clipped', 0], ['clippedAfterEnter', 1], ['lostEnter', 2]
        ] as const
        const text = line(1200)
        const results = await Promise.all(rows.map(async ([scenario, enters]) => {
            const { chat, writes } = await session({ agent, scenario })
            const attempt = await chat.deliverNotice(ID, text, 0)
            return { scenario, enters, attempt, writes }
        }))
        for (const { scenario, enters, attempt, writes } of results) {
            expect.soft(attempt, scenario).toEqual({ status: scenario === 'lostEnter' ? 'sent' : 'left' })
            expect.soft(writes, scenario).toEqual([agent === 'codex' ? pasted(text) : text, ...Array(enters).fill('\r')])
        }
    })
}

test('T1608 an opaque notice fold allows one Enter, none after a person types, and never proves submission', async () => {
    test.setTimeout(30_000)
    const text = line(1500)
    const results = await Promise.all((['chars', 'characters', 'claude'] as const).flatMap(fold =>
        (['keep', 'personKey'] as const).map(async scenario => {
            const agent = fold === 'claude' ? 'claude' : 'codex'
            const { chat, writes, mirror } = await session({ agent, fold, scenario })
            const attempt = await chat.deliverNotice(ID, text, 0)
            const box = agent === 'codex' ? mirror.codexInput(ID) : mirror.inputBox(ID)
            return { fold, scenario, attempt, writes, box }
        })
    ))
    for (const { fold, scenario, attempt, writes, box } of results) {
        const caseName = fold + ' ' + scenario
        expect.soft(attempt, caseName).toEqual({ status: 'left' })
        expect.soft(box?.typed, caseName).toBe(fold === 'claude' ? '[Pasted text #1]' : '[Pasted Content 1500 ' + fold + ']')
        expect.soft(writes, caseName).toEqual([fold === 'claude' ? text : pasted(text), ...(scenario === 'keep' ? ['\r'] : [])])
    }
})

test('T1608 a fold already in the composer belongs to the person', async () => {
    const { chat, writes } = await session({ draft: '[Pasted Content 1500 chars]' })
    expect(await chat.deliverNotice(ID, line(1500), 0)).toEqual({ status: 'waiting', reason: 'input_busy' })
    expect(writes).toEqual([])
})

test('T1608 a newline swallowed by the Codex paste is not a submission or permission to press Enter again', async () => {
    const text = line(1500)
    const { api, writes } = await session({ fold: 'chars', scenario: 'absorbedEnter' })
    expect((await api.sendInput(ID, { text, client: CLIENT })).submitted).toBe(false)
    expect(writes).toEqual([pasted(text), '\r'])
})
