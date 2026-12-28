import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConversationService } from '../../src/main/ConversationService'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'

for (const remoteHost of [undefined, 'other-mac']) {
    test(`T1897 ${remoteHost ?? 'local'}: the permission spinner and question tabs wait for an answer`, async () => {
        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
        const poller = new SessionScreenStatusPoller({ mirror, hookStatus: () => null, publish: () => {} })
        const service = new ConversationService({
            session: () => ({ cwd: '/nonexistent', cliToolName: 'opencode', remoteHost }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror, hasTerminal: () => true, writeInput: () => { throw Error('Unexpected key') },
            type: async () => false, onChange: () => {}
        })
        const screens = {
            single: 'question', permission: 'permission', next: 'question', tabs: 'question',
            review: 'review', close: 'question', pane160: 'question', 'pane160-busy': 'question'
        }
        const capture = (name: string) => readFileSync(join(__dirname, 'fixtures/opencode/2.5.1/panels', name + '.ansi'), 'utf8')
        try {
            for (const [id, kind] of Object.entries(screens)) {
                events.emit('created', id, id.startsWith('pane160') ? 160 : 110, 36)
                events.emit('output', id, capture(id))
                expect(await mirror.flush(id)).not.toBe(false)
                if (id === 'permission') expect(mirror.screen(id).join('\n')).toMatch(/[\u2800-\u28ff] printf rejected-sample/)
                expect(mirror.showsAwaitingInput(id)).toBe(true)
                expect(mirror.showsAwaitingInput(id, 'status')).toBe(true)
                expect(mirror.showsBusy(id)).toBe(false)
                expect(poller.tick()).toContainEqual(expect.objectContaining({ sessionId: id, state: 'waiting' }))
                const snapshot = await service.getConversation(id)
                expect(snapshot).toMatchObject({ working: false, prompt: { kind, answerable: id !== 'close' } })
                if (id === 'pane160-busy') expect(mirror.screenStatus(id).question).toBe('What does esc to interrupt do?')
                if (id === 'single' || id === 'close') {
                    if (id === 'single') events.emit('output', id, capture('second'))
                    const result = await service.answerPrompt(id, { signature: snapshot.prompt!.signature, optionIndex: 1 })
                    expect(result).toMatchObject({ status: 'rejected', reason: id === 'single' ? 'prompt_changed' : 'not_answerable' })
                }
            }
            const shown = (await service.getConversation('pane160')).prompt!
            const window = '\x1b[48;5;17m\x1b[10;51H' + ' '.repeat(60) + '\x1b[11;51H' + '   Commands'.padEnd(54) + 'esc   \x1b[0m'
            events.emit('output', 'pane160', window)
            await mirror.flush('pane160')
            expect(mirror.opencodeWindow('pane160')).toBe(true)
            expect(await service.answerPrompt('pane160', { signature: shown.signature, optionIndex: 0 })).toMatchObject({ reason: 'prompt_changed' })
            events.emit('output', 'single', capture('answered'))
            await mirror.flush('single')
            expect(poller.tick()).toContainEqual(expect.objectContaining({ sessionId: 'single', state: 'idle' }))
            expect((await service.getConversation('single')).prompt).toBeNull()
        } finally {
            for (const id of Object.keys(screens)) service.forget(id)
            mirror.disposeAll()
        }
    })
}
