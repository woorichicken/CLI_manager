import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { answerSteps, readPrompt, KEYS } from '../../src/main/promptScreen'
import { readChatAttachmentImage } from '../../src/main/chatAttachments'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { ATTACHMENT_IMAGE_REF } from '../../src/shared/conversation'
import { PHONE_IMAGE_PREVIEW_BYTES } from '../../src/shared/phone'
import type { ChatTransport } from '../../src/shared/conversation'
import { cachedChatImage, loadChatImage } from '../../src/renderer/src/components/ChatView/chatContext'
import { phoneAttachmentImage } from '../../src/main/phone/phoneFiles'

/**
 * T295 — fb-1204 Chat, the parts without an app.
 *
 * 4a695796 «계속 submit 이 안된 상태에서 질문이 끝남»: Claude Code 2.1.335 (the report's) and 2.1.336 (recorded here,
 * 2026-12-04) end a two-question AskUserQuestion on a review with no question line and no key hint — «Review your
 * answers», the answers, «1. Submit answers · 2. Cancel». The reader knew 2.1.319's review only (its «Ready to submit
 * your answers?»): the Chat drew no card there, and the answers given in its cards were never submitted from it.
 * The screens are real 2.1.336 captures with neutral words (the report's own words stay out of the repository).
 *
 * 1c521ddd: a picture the person attached is read for their bubble by an `attachment:` ref — only a file this
 * conversation names, only from the attachments folder, only a picture Chromium draws, not over the size limit.
 */

const PROMPTS = path.join(__dirname, 'fixtures/prompts')
const screen = (name: string): string[] => fs.readFileSync(path.join(PROMPTS, name), 'utf8').replace(/\s+$/, '').split('\n')

test.describe('T295 4a695796 the 2.1.336 review of two answers is a card', () => {
    test('each question tab is a card, as before', () => {
        const first = readPrompt(screen('claude-2.1.336-ask-two-tabs-q1.txt'), 'claude')!
        expect(first.kind).toBe('question')
        expect(first.question).toContain('「이름표」를 어떤 모양으로 만들까요?')
        expect(first.question).toContain('아직 하나도 없습니다)')
        expect(first.options.map((option) => option.label)).toEqual(['나무 팻말 (Recommended)', '종이 꼬리표', 'Type something.', 'Chat about this'])
        expect(first.steps?.map((step) => step.label)).toEqual(['이름표 모양', '붙일 범위', 'Submit'])
        const second = readPrompt(screen('claude-2.1.336-ask-two-tabs-q2.txt'), 'claude')!
        expect(second.steps?.map((step) => step.answered)).toEqual([true, false, false])
    })

    test('the review with no question and no hint: Submit answers or Cancel, the answers listed', () => {
        const menu = readPrompt(screen('claude-2.1.336-review-no-question.txt'), 'claude')
        expect(menu).not.toBeNull()
        expect(menu!.kind).toBe('review')
        expect(menu!.question).toBe('Ready to submit your answers?')
        expect(menu!.options.map((option) => [option.label, option.selected])).toEqual([['Submit answers', true], ['Cancel', false]])
        expect(menu!.answerable).toBe(true)
        expect(menu!.context).toEqual([
            '정원 화분에 붙일 「이름표」를 어떤 모양으로 만들까요? (참고: 지금은 「봄 정원」 화분 열두 개에만 이름표가 있고, 「겨울 창가」 화분 서른 개에는 아직 하나도 없습니다) → 종이 꼬리표',
            '이름표를 어디까지 붙일까요? 이름을 아는 화분만 붙이고, 모르는 화분은 계속 비워 둡니다. → 새 화분만'
        ])
        expect(menu!.steps?.map((step) => step.answered)).toEqual([true, true, false])
        // Submit answers is highlighted: Enter submits (what the terminal does, recorded); Cancel is one down
        expect(answerSteps(menu!, { signature: menu!.signature, optionIndex: 0 })).toEqual([{ key: KEYS.enter }])
        expect(answerSteps(menu!, { signature: menu!.signature, optionIndex: 1 })).toEqual([{ key: KEYS.down }, { key: KEYS.enter }])
    })

    test('submitted (anything under it), or other options under the heading: no card', () => {
        const lines = screen('claude-2.1.336-review-no-question.txt')
        expect(readPrompt([...lines, '', "⏺ Answered Claude's questions:"], 'claude')).toBeNull()
        expect(readPrompt([...lines, '', '✻ Working… (2s · ↓ 10 tokens)'], 'claude')).toBeNull()
        expect(readPrompt(lines.map((line) => line.replace('2. Cancel', '2. Later')), 'claude')).toBeNull()
        // the heading in the agent's own answer, a list under it: words, not the dialog
        expect(readPrompt(['⏺ Review your answers', '', '  1. Submit answers', '  2. Cancel', '', '─'.repeat(40), '❯ ', '─'.repeat(40)], 'claude')).toBeNull()
        // PR #279 review: no input box at all, the agent's words are the heading and a list — no answer under the heading
        expect(readPrompt(['Some notes.', '', 'Review your answers', '', '1. Submit answers', '2. Cancel'], 'claude')).toBeNull()
        expect(readPrompt(['Review your answers', '', 'Then pick one:', '❯ 1. Submit answers', '  2. Cancel'], 'claude')).toBeNull()
    })

    test('PR #279 r2: a line between the heading and the answers (a warning) still makes the card; too far, not', () => {
        const lines = screen('claude-2.1.336-review-no-question.txt')
        const at = lines.findIndex((line) => line.trim() === 'Review your answers')
        const warned = [...lines.slice(0, at + 1), '', '⚠ You have not answered all questions', ...lines.slice(at + 1)]
        const menu = readPrompt(warned, 'claude')
        expect(menu?.question).toBe('Ready to submit your answers?')
        expect(menu?.options.map((option) => option.label)).toEqual(['Submit answers', 'Cancel'])
        // the heading in words with a list far below it: not the review
        const far = [...lines.slice(0, at + 1), 'one', 'two', 'three', 'four', 'five', ...lines.slice(at + 1)]
        expect(readPrompt(far, 'claude')).toBeNull()
    })
})

// ---- attachments -------------------------------------------------------------------------------------

/** a 1×1 PNG */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')

function folders() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t295-'))
    const root = path.join(home, 'climanager-chat')
    fs.mkdirSync(path.join(root, '2026-12-04'), { recursive: true })
    return { home, root }
}

test.describe('T295 1c521ddd an attached picture is read from the attachments folder only', () => {
    test('a picture there reads as a data: URL', async () => {
        const { root } = folders()
        const file = path.join(root, '2026-12-04', '1764800000000-a1b2c3d4.png')
        fs.writeFileSync(file, PNG)
        expect(await readChatAttachmentImage(root, file)).toBe(`data:image/png;base64,${PNG.toString('base64')}`)
        const jpg = file.replace('.png', '.JPG')
        fs.writeFileSync(jpg, PNG)
        expect((await readChatAttachmentImage(root, jpg))?.startsWith('data:image/jpeg;base64,')).toBe(true)
    })

    test('out of the folder, through a link, `..`, not a picture, empty or too big: nothing', async () => {
        const { home, root } = folders()
        const outside = path.join(home, 'secret.png')
        fs.writeFileSync(outside, PNG)
        expect(await readChatAttachmentImage(root, outside)).toBeNull()
        const link = path.join(root, '2026-12-04', 'link.png')
        fs.symlinkSync(outside, link)
        expect(await readChatAttachmentImage(root, link)).toBeNull()
        expect(await readChatAttachmentImage(root, path.join(root, '2026-12-04', '..', '..', 'secret.png'))).toBeNull()
        const text = path.join(root, '2026-12-04', 'notes.txt')
        fs.writeFileSync(text, 'hello')
        expect(await readChatAttachmentImage(root, text)).toBeNull()
        const heic = path.join(root, '2026-12-04', 'photo.heic')
        fs.writeFileSync(heic, PNG)
        expect(await readChatAttachmentImage(root, heic)).toBeNull()
        const empty = path.join(root, '2026-12-04', 'empty.png')
        fs.writeFileSync(empty, '')
        expect(await readChatAttachmentImage(root, empty)).toBeNull()
        const big = path.join(root, '2026-12-04', 'big.png')
        fs.closeSync(fs.openSync(big, 'w'))
        fs.truncateSync(big, 32 * 1024 * 1024 + 1)
        expect(await readChatAttachmentImage(root, big)).toBeNull()
        expect(await readChatAttachmentImage(root, path.join(root, '2026-12-04', 'missing.png'))).toBeNull()
        expect(await readChatAttachmentImage(root, 'relative.png')).toBeNull()
    })

    test('getImage reads an attachment only when this conversation names it', async () => {
        const { home, root } = folders()
        const named = path.join(root, '2026-12-04', '1764800000000-aaaa1111.png')
        const other = path.join(root, '2026-12-04', '1764800000001-bbbb2222.png')
        fs.writeFileSync(named, PNG)
        fs.writeFileSync(other, PNG)
        const project = path.join(home, 'project')
        fs.mkdirSync(project)
        const claudeDir = path.join(home, 'claude')
        const id = '00000000-0000-4000-8000-0000000a0291'
        const file = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, [
            { type: 'user', uuid: '00000000-0000-4000-8000-000000000001', timestamp: '2026-12-04T01:00:00.000Z', message: { role: 'user', content: `@${named} why does this keep failing` } },
            { type: 'assistant', uuid: '00000000-0000-4000-8000-000000000002', timestamp: '2026-12-04T01:00:01.000Z', message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Looking.' }] } }
        ].map((entry) => JSON.stringify(entry)).join('\n') + '\n')
        let remote = false
        const deps: ConversationServiceDeps = {
            session: () => ({ cwd: project, cliSessionId: id, cliToolName: 'claude', ...(remote ? { remoteHost: 'mini' } : {}) }),
            reader: new TranscriptReader({ claudeConfigDir: () => claudeDir, codexHome: () => '/nonexistent' }),
            mirror: { screen: () => [], flush: async () => undefined, lastOutputAt: () => 0, hasExited: () => false, showsAwaitingInput: () => false, inputBox: () => ({ typed: '' }), codexInput: () => ({ typed: '' }) },
            hasTerminal: () => true,
            writeInput: () => undefined,
            type: async () => true,
            onChange: () => undefined,
            attachmentRoot: root
        }
        const service = new ConversationService(deps)
        expect(await service.getImage('s', `${ATTACHMENT_IMAGE_REF}${named}`)).toBe(`data:image/png;base64,${PNG.toString('base64')}`)
        // the same folder, a file this conversation never named: a ref is no key to it
        expect(await service.getImage('s', `${ATTACHMENT_IMAGE_REF}${other}`)).toBeNull()
        // a message that attaches a picture moments after a reading: the moment's reading is not the last word
        fs.appendFileSync(file, JSON.stringify({ type: 'user', uuid: '00000000-0000-4000-8000-000000000003', timestamp: '2026-12-04T01:00:02.000Z', message: { role: 'user', content: `@${other} and this` } }) + '\n')
        expect(await service.getImage('s', `${ATTACHMENT_IMAGE_REF}${other}`)).toBe(`data:image/png;base64,${PNG.toString('base64')}`)
        // a remote session's paths are the host's
        remote = true
        expect(await service.getImage('s', `${ATTACHMENT_IMAGE_REF}${named}`)).toBeNull()
    })
})

test.describe('T295 1c521ddd the phone draws an attached picture through the file links\' road (0010)', () => {
    test('drive, from the page, named, a picture under the phone limit: a data: URL — anything else: nothing', async () => {
        const { home, root } = folders()
        const named = path.join(root, '2026-12-04', '1764800000000-cccc3333.png')
        fs.writeFileSync(named, PNG)
        const unnamed = path.join(root, '2026-12-04', '1764800000001-dddd4444.png')
        fs.writeFileSync(unnamed, PNG)
        // the phone's picture limit (10 MB), not the attachment limit (32 MB)
        const big = path.join(root, '2026-12-04', '1764800000002-eeee5555.png')
        fs.closeSync(fs.openSync(big, 'w'))
        fs.truncateSync(big, PHONE_IMAGE_PREVIEW_BYTES + 1)
        const notes = path.join(root, '2026-12-04', 'notes.txt')
        fs.writeFileSync(notes, 'hello')
        let allowed = true
        const ask = (filePath: string, over: { role?: 'drive' | 'watch'; fetchSite?: string | null; session?: string } = {}) =>
            phoneAttachmentImage(over.session ?? 's', filePath, {
                files: { home, maskLines: (lines) => ({ lines, masked: 0 }), record: () => undefined },
                role: over.role ?? 'drive',
                fetchSite: over.fetchSite === undefined ? 'same-origin' : over.fetchSite,
                sessionExists: (id) => id === 's',
                mentionedPaths: async () => ({ paths: new Set([named, big, notes]) }),
                stillAllowed: () => allowed,
                attachmentRoot: root
            })
        expect(await ask(named)).toBe(`data:image/png;base64,${PNG.toString('base64')}`)
        expect(await ask(named, { fetchSite: null })).not.toBeNull()
        expect(await ask(unnamed)).toBeNull()
        expect(await ask(big)).toBeNull()
        expect(await ask(notes)).toBeNull()
        expect(await ask(named, { role: 'watch' })).toBeNull()
        expect(await ask(named, { fetchSite: 'cross-site' })).toBeNull()
        expect(await ask(named, { session: 'gone' })).toBeNull()
        // a picture the chat names outside the attachments folder: the chip (it opens in the file panel)
        const elsewhere = path.join(home, 'shot.png')
        fs.writeFileSync(elsewhere, PNG)
        const askElsewhere = await phoneAttachmentImage('s', elsewhere, {
            files: { home, maskLines: (lines) => ({ lines, masked: 0 }), record: () => undefined },
            role: 'drive', fetchSite: 'same-origin', sessionExists: () => true,
            mentionedPaths: async () => ({ paths: new Set([elsewhere]) }), stillAllowed: () => true, attachmentRoot: root
        })
        expect(askElsewhere).toBeNull()
        allowed = false
        expect(await ask(named)).toBeNull()
    })
})

test.describe('T295 451d891a a message the API typed is marked even when its turn was read first', () => {
    test('marksChanged tells whoever watches to read again; nobody watching, nothing is sent', () => {
        const changes: Array<[string, number]> = []
        const service = new ConversationService({
            session: () => null,
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror: { screen: () => [], flush: async () => undefined, lastOutputAt: () => 0, hasExited: () => false, showsAwaitingInput: () => false, inputBox: () => ({ typed: '' }), codexInput: () => ({ typed: '' }) },
            hasTerminal: () => true,
            writeInput: () => undefined,
            type: async () => true,
            onChange: (sessionId, revision) => changes.push([sessionId, revision])
        })
        service.marksChanged('s')
        expect(changes).toEqual([])
        service.subscribe('s')
        service.marksChanged('s')
        service.marksChanged('s')
        expect(changes.map(([id]) => id)).toEqual(['s', 's'])
        expect(changes[1][1]).toBeGreaterThan(changes[0][1])
        service.unsubscribe('s')
        service.forget('s')
    })
})

test.describe('T295 1c521ddd a picture that could not be read is asked for again', () => {
    test('loadChatImage keeps pictures, not misses', async () => {
        let answer: string | null = null
        let asked = 0
        const transport = { getImage: async () => { asked += 1; return answer } } as unknown as ChatTransport
        expect(await loadChatImage(transport, 't295', 'attachment:/x.png')).toBeNull()
        expect(cachedChatImage('t295', 'attachment:/x.png')).toBeUndefined()
        answer = 'data:image/png;base64,AA=='
        expect(await loadChatImage(transport, 't295', 'attachment:/x.png')).toBe(answer)
        expect(await loadChatImage(transport, 't295', 'attachment:/x.png')).toBe(answer)
        expect(asked).toBe(2)
    })
})
