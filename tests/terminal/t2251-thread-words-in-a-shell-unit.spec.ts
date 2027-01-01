import { expect, test } from '@playwright/test'
import { FIRST_WORDS, openThread, type Opening } from './fixtures/thread-opening'

/** T2251 — the first message of a new thread is not typed into the shell that its agent left, and still goes in whenever that is not certain. */

test('T2251 only a shell reads the new session: nothing is typed, and the words are nowhere', async () => {
    const { result, writes } = await openThread({ readers: ['shell'] })
    expect(writes).toEqual([])
    expect(result).toMatchObject({ messageSent: false, messageUnsent: true, note: expect.stringContaining('The first message was not sent: The agent has ended: only a shell is in front') })
})

const GOES_IN: [string, Opening][] = [
    ['the agent reads it', { readers: ['program'] }],
    ['it cannot be told what reads it', { readers: [null] }],
    ['it cannot be told at first', { readers: [null, 'program'] }],
    ['the look at it fails', { readers: ['fails'] }],
    ['this terminal cannot be asked', { readers: ['unaskable'] }],
    ['the shell is still starting the agent', { readers: ['shell', 'program'], shellSince: Date.now() }]
]
for (const [name, how] of GOES_IN) {
    test(`T2251 ${name}: it goes in, once`, async () => {
        const { result, writes } = await openThread(how)
        expect(writes).toEqual([FIRST_WORDS, '\r'])
        expect(result).toMatchObject({ messageSent: true })
        expect(result).not.toHaveProperty('messageUnsent')
    })
}
