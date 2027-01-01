import { expect, test } from '@playwright/test'
import { appWithRemote, endSilentMacs, SESSION, wait, type RemoteApp } from './fixtures/silent-mac'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()
test.afterEach(endSilentMacs)

/**
 * T2196 — text the app types into a session on another Mac whose link went silent. Its copy of the screen stays as it
 * was, an empty input, which used to read as «taken»: the text was lost and said to be sent. After an Enter nothing was
 * heard behind, the answer is that it is not known, and no second Enter goes after the first.
 */
const UNKNOWN = { refused: 'outcome_unknown', written: true }
const NOT_KNOWN = /whether it went in is not known/
const ways: Record<string, { run: (a: RemoteApp) => Promise<unknown>; unknown: Record<string, unknown>; sent: Record<string, unknown> }> = {
    '/input': { run: (a) => a.api({ text: 'do it' }), unknown: UNKNOWN, sent: { submitted: true } },
    '/input with wait': { run: (a) => a.mcpWait(), unknown: UNKNOWN, sent: { submitted: true } },
    'requireAgent': { run: (a) => a.api({ text: 'do it', requireForeground: 'not-shell', holdFromShell: 'known' }), unknown: UNKNOWN, sent: { submitted: true } },
    'Chat': { run: (a) => a.chat.send(SESSION, 'do it'), unknown: { status: 'sent', notice: expect.stringMatching(NOT_KNOWN) }, sent: { status: 'sent' } },
    'a checklist answer': { run: (a) => a.answer(), unknown: { status: 'failed', note: expect.stringMatching(NOT_KNOWN) }, sent: { status: 'typed' } },
    'a notice': { run: (a) => a.notice(), unknown: { status: 'unknown' }, sent: { status: 'sent' } }
}
/** The link stops just before the Enter gets there, or just after it did. */
function silenceAtEnter(a: RemoteApp, when: 'before' | 'after'): void {
    const input = a.agent.input.bind(a.agent)
    let done = false
    a.agent.input = (data) => {
        if (when === 'after' && !done && data.includes('\r')) {
            done = true
            a.silence()
        }
        input(data)
        if (when === 'before' && !done && !data.includes('\r')) {
            done = true
            // what the text itself printed still arrives
            setTimeout(a.silence, 20)
        }
    }
}

/** The agent takes its next Enter and shows nothing for it. */
function swallowEnter(a: RemoteApp): void {
    const input = a.agent.input.bind(a.agent)
    let done = false
    a.agent.input = (data) => {
        if (done || data !== '\r') return input(data)
        done = true
        a.agent.enters++
    }
}

for (const [name, { run, unknown, sent }] of Object.entries(ways)) {
    test(`T2196 ${name}: the link is heard: sent, one Enter`, async () => {
        const a = await appWithRemote()
        expect(await run(a)).toMatchObject(sent)
        expect(a.agent).toMatchObject({ enters: 1, draft: '' })
        expect(a.agent.prompts).toHaveLength(1)
    })

    test(`T2196 ${name}: the link is heard, and the agent ate the Enter without a sign: pressed again, sent`, async () => {
        const a = await appWithRemote()
        swallowEnter(a)
        expect(await run(a)).toMatchObject(sent)
        expect(a.agent).toMatchObject({ enters: 2, draft: '' })
        expect(a.agent.prompts).toHaveLength(1)
    })

    // these two ask that Mac first, or need its Enter: nothing is typed into a link already silent
    if (name !== 'requireAgent') {
        test(`T2196 ${name}: the link went silent a second ago, and its ssh ends: not known`, async () => {
            const a = await appWithRemote()
            a.silence()
            await wait(1_000)
            expect(await run(a)).toMatchObject(unknown)
            a.sshEnds()
            await wait(40_000)
            expect(a.agent).toMatchObject({ enters: 0, prompts: [] })
        })
    }

    for (const when of ['before', 'after'] as const) {
        test(`T2196 ${name}: silent ${when} the Enter gets there, then back: not known, and one Enter in all`, async () => {
            const a = await appWithRemote()
            silenceAtEnter(a, when)
            expect(await run(a)).toMatchObject(unknown)
            a.back()
            await wait(40_000)
            expect(a.agent).toMatchObject({ enters: 1, draft: '' })
            expect(a.agent.prompts).toHaveLength(1)
        })
    }

    test(`T2196 ${name}: the permission question that came in the silence is not answered`, async () => {
        const a = await appWithRemote()
        a.agent.asksAfterMs = 2_000
        silenceAtEnter(a, 'after')
        await run(a)
        a.back()
        await wait(20_000)
        expect(a.agent).toMatchObject({ enters: 1, menuAnswered: 0, menu: true })
    })
}

test('T2196 a Chat message that waited its turn stays as one whose outcome is not known, and is not sent again', async () => {
    const a = await appWithRemote()
    a.chat.subscribe(SESSION)
    expect(await a.chat.send(SESSION, 'first')).toMatchObject({ status: 'sent' })
    await a.screen()
    expect(await a.chat.send(SESSION, 'second')).toMatchObject({ status: 'queued' })
    await expect.poll(async () => { await wait(100); return a.screen() }, { intervals: [1] }).toContain('ANSWER 1')
    a.silence()
    await wait(8_000)
    const { unsent } = await a.chat.getConversation(SESSION) as unknown as { unsent: { id: string; text: string; reason: string }[] }
    expect(unsent).toMatchObject([{ text: 'second', reason: 'not_known' }])
    a.sshEnds()
    await wait(40_000)
    expect(await a.chat.sendQueuedNow(SESSION, unsent[0].id)).toMatchObject({ status: 'rejected' })
    expect(a.agent.prompts).toEqual(['first'])
})

test('T2196 the link goes silent after an Enter that was eaten: no second one into it, which would answer the question that came', async () => {
    const a = await appWithRemote()
    swallowEnter(a)
    const sending = a.api({ text: 'do it' })
    await wait(1_500)
    expect(a.agent.enters).toBe(1)
    a.silence()
    a.agent.menu = true
    expect(await sending).toEqual(UNKNOWN)
    a.back()
    await wait(40_000)
    expect(a.agent).toMatchObject({ enters: 1, menuAnswered: 0, menu: true })
})

test('T2196 what was printed before the Enter and arrives behind it is no answer to it', async () => {
    const a = await appWithRemote()
    const earlier = a.agent.screen()
    const write = a.tm.writeInput.bind(a.tm)
    a.tm.writeInput = (id: string, data: string, source: string) => {
        if (data === '\r') {
            a.mac.lateMs = 400
            a.agent.out(earlier)
            a.silence()
        }
        return write(id, data, source)
    }
    expect(await a.api({ text: 'do it' })).toEqual(UNKNOWN)
})

test('T2196 the answer names what is not known, not the copy of the screen', async () => {
    const a = await appWithRemote()
    silenceAtEnter(a, 'before')
    expect(await a.chat.send(SESSION, 'do it')).toMatchObject({ notice: expect.stringContaining('the terminal host did not answer') })
})

test('T2196 not known: whoever sent it is on record once, as it may still go in, and the answer says not to send it again', async () => {
    const sentBy = { caller: 'lead', client: 'clim' }
    for (const when of ['before', 'after'] as const) {
        const a = await appWithRemote()
        silenceAtEnter(a, when)
        const error = await a.service.sendInput(SESSION, { text: 'do it', ...sentBy }).catch((e: Error) => e) as Error
        expect(error.message).toContain('do not send it again')
        expect(error.message).toContain('still in the input box, press Enter only')
        expect(error.message).not.toContain('before sending')
        expect(a.noted).toEqual([{ text: 'do it', ...sentBy }])

        // a first prompt ends the same way
        const api = a.service as any
        api.typeAndSubmit = async () => { throw error }
        api.waitForStartup = async () => true
        a.tm.hasTerminal = () => true
        const opened = await api.openSession({ workspaceId: 'w', command: 'claude', prompt: 'start', ...sentBy })
        expect(opened).toMatchObject({ promptSent: false, promptRefused: { code: 'outcome_unknown', written: true } })
        expect(a.noted.slice(1)).toEqual([{ text: 'start', ...sentBy }])
    }
    const answered = await appWithRemote()
    silenceAtEnter(answered, 'after')
    const from = Date.now()
    await answered.answer()
    expect(answered.noted).toHaveLength(1)
    expect(answered.notedAt[0] - from, 'when it was typed, not when the wait ended').toBeLessThan(1_000)
    const person = await appWithRemote()
    silenceAtEnter(person, 'after')
    await person.chat.send(SESSION, 'do it')
    expect(person.noted).toEqual([])
    const refused = await appWithRemote()
    refused.silence()
    await wait(12_000)
    await refused.api({ text: 'do it' })
    expect(refused.agent.prompts).toEqual([])
})

test('T2196 the line this app writes about refused keys is not that Mac being heard', async () => {
    const a = await appWithRemote()
    a.silence()
    await wait(1_000)
    const sending = a.api({ text: 'do it' })
    await wait(1_000)
    a.tm.sayKeysRefused(SESSION)
    expect(await sending).toEqual(UNKNOWN)
    expect(await a.screen()).toContain('Not sent')
})

for (const [what, input] of [['an empty line', { text: '' }], ['spaces', { text: '  ' }], ['a key alone', { keys: ['enter'] }], ['text without its Enter', { text: 'x', submit: false }]] as const) {
    test(`T2196 ${what} changes no screen, and is answered as before`, async () => {
        const a = await appWithRemote()
        a.agent.out = () => {}
        const from = Date.now()
        expect(await a.api(input)).toEqual({ submitted: true })
        expect(Date.now() - from, 'nothing is waited for').toBeLessThan(2_000)
    })
}

for (const [roundTripMs, answer] of [[1_000, { submitted: true }], [2_000, { submitted: true }], [4_000, UNKNOWN]] as const) {
    test(`T2196 slow and alive, ${roundTripMs} ms there and back: ${'refused' in answer ? 'not known' : 'sent'}, and in once`, async () => {
        const a = await appWithRemote()
        a.mac.lateMs = roundTripMs
        expect(await a.api({ text: 'do it' })).toEqual(answer)
        await wait(30_000)
        expect(a.agent).toMatchObject({ prompts: ['do it'], enters: 1 })
        expect(a.refusal(SESSION)).toBeNull()
    })
}

for (const [name, { run, sent }] of Object.entries(ways)) {
    test(`T2196 ssh and tmux, ${name}: sent, and an Enter the agent ate without a sign is pressed again`, async () => {
        for (const tmux of [true, 'kept'] as const) {
            const heard = await appWithRemote({ tmux })
            expect(await run(heard)).toMatchObject(sent)
            expect(heard.agent).toMatchObject({ enters: 1, draft: '' })
        }
        const a = await appWithRemote({ tmux: true })
        swallowEnter(a)
        expect(await run(a)).toMatchObject(sent)
        expect(a.agent).toMatchObject({ enters: 2, draft: '' })
        expect(a.agent.prompts).toHaveLength(1)
    })

    test(`T2196 ${name}: the Enter goes in while that Mac is asked before another, and its person writes on: their words are left alone`, async () => {
        const a = await appWithRemote()
        const input = a.agent.input.bind(a.agent)
        let held = false
        a.agent.input = (data) => {
            if (held || data !== '\r') return input(data)
            held = true
        }
        const arrived = a.client.arrived.bind(a.client)
        let asked = 0
        a.client.arrived = async () => {
            if (++asked === 2) {
                input('\r')
                input('next words')
                await wait(1_000)
            }
            return arrived()
        }
        const result = await run(a)
        if (name !== 'a notice') expect(result).toMatchObject(sent)
        await wait(10_000)
        expect(asked).toBe(2)
        expect(a.agent).toMatchObject({ enters: 1, draft: 'next words' })
        expect(a.agent.prompts).toHaveLength(1)
    })
}
