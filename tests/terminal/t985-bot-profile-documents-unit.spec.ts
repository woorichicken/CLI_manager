import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import zlib from 'zlib'
import { BOT_PICTURE_FILES, botSessionTitle, cleanBotDisplayName, readableBotProfile } from '../../src/shared/bots'
import { gifShape } from '../../src/shared/gif'
import { faceGif, noiseGif } from './fixtures/gif'
import { createBotHome, readBotCommand } from '../../src/main/botHomes'
import { botPictureView, checkedBotProfile, readBotPicture, readBotProfile, saveBotProfile, type BotProfileInput, type ShrinkPng } from '../../src/main/botProfile'
import { parseRemoteBots, RemoteBots } from '../../src/main/RemoteBots'
import { answerDocuments, mentionedPaths } from '../../src/renderer/src/components/ChatView/chatMentions'
import { chatPreferencesOf } from '../../src/shared/conversation'
import { SETTING_RULES } from '../../src/main/settingsApi'

/**
 * T985 — without Electron: how a bot is shown (55b297f1, decision 0027 «A bot's shown name and picture») and which
 * documents an answer draws (65d6475e, decision 0013 «In the chat»).
 *
 * A shown name goes in bot.json beside its other keys and a picture in avatar.png; the folder and the command stay ·
 * null takes each out · a GIF is kept as it came, told by its bytes, and one past a limit is refused with every reason ·
 * a link, a non-PNG, a huge PNG, a long name and a broken bot.json write nothing · another Mac's
 * answer is checked again, its picture read once per version · a session the person renamed keeps their name.
 * Documents: whole paths only, in order, once; not a relative path, a line of a source, or one in a code block.
 *
 * Fails on the code before this change: the modules are not there.
 */

function png(width: number, height: number): Buffer {
    const chunk = (type: string, body: Buffer): Buffer => {
        const head = Buffer.from(type, 'latin1')
        const crc = Buffer.alloc(4)
        crc.writeUInt32BE(zlib.crc32(Buffer.concat([head, body])) >>> 0)
        const size = Buffer.alloc(4)
        size.writeUInt32BE(body.length)
        return Buffer.concat([size, head, body, crc])
    }
    const header = Buffer.alloc(13)
    header.writeUInt32BE(width, 0)
    header.writeUInt32BE(height, 4)
    header.set([8, 2, 0, 0, 0], 8)
    const rows = Buffer.alloc(Math.min(height, 64) * (1 + Math.min(width, 64) * 3), 120)
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
const url = (bytes: Buffer): string => `data:image/png;base64,${bytes.toString('base64')}`
const code = async (work: () => unknown): Promise<string> => {
    try {
        await work()
        return 'saved'
    } catch (error) {
        return (error as { code?: string }).code ?? String(error)
    }
}

test.describe('T985 a bot\'s shown name and picture', () => {
    let root = ''
    let home = ''
    const small = png(96, 96)
    const noShrink = (): null => null
    const save = async (input: BotProfileInput, shrink: ShrinkPng = noShrink): Promise<void> => saveBotProfile(home, await checkedBotProfile(input, shrink))
    test.beforeEach(() => {
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't985-')))
        createBotHome(root, { name: 'event', command: 'claude --model haiku' })
        home = path.join(root, 'event')
    })
    test.afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

    test('kept in the home, the command and the real name untouched; null takes them out', async () => {
        expect(readBotProfile(home)).toEqual({})
        await save({ displayName: '  이벤트\n 담당  ', picture: url(small) })
        expect(JSON.parse(fs.readFileSync(path.join(home, 'bot.json'), 'utf-8'))).toEqual({ command: 'claude --model haiku', displayName: '이벤트 담당' })
        expect(readBotCommand(home)).toBe('claude --model haiku')
        expect(fs.readFileSync(path.join(home, BOT_PICTURE_FILES.png)).equals(small)).toBe(true)
        const first = readBotProfile(home)
        expect(first).toMatchObject({ displayName: '이벤트 담당', picture: expect.stringMatching(/^[a-z0-9-]+$/) })
        expect(readBotPicture(home)?.bytes.equals(small)).toBe(true)

        await save({ displayName: null })
        expect(JSON.parse(fs.readFileSync(path.join(home, 'bot.json'), 'utf-8'))).toEqual({ command: 'claude --model haiku' })
        expect(readBotProfile(home).picture).toBe(first.picture)
        await save({ picture: null })
        expect(readBotProfile(home)).toEqual({})
        expect(fs.readdirSync(home).filter((name) => name.endsWith('.tmp'))).toEqual([])
    })

    test('a picture that is not small is made so; a file of this Mac can be named', async () => {
        const wide = path.join(root, 'wide.png')
        fs.writeFileSync(wide, png(800, 400))
        const asked: number[] = []
        await save({ picturePath: wide }, (_png, size) => {
            asked.push(size)
            return small
        })
        expect(asked).toEqual([96])
        expect(readBotPicture(home)?.bytes.equals(small)).toBe(true)
    })

    test('what cannot be kept writes nothing', async () => {
        const before = fs.readFileSync(path.join(home, 'bot.json'), 'utf-8')
        const link = path.join(root, 'link.png')
        fs.writeFileSync(path.join(root, 'real.png'), small)
        fs.symlinkSync(path.join(root, 'real.png'), link)
        const refused: Array<[BotProfileInput, string]> = [
            [{}, 'bad_request'],
            [{ displayName: 7 }, 'bad_request'],
            [{ displayName: '가'.repeat(41) }, 'too_long'],
            [{ displayName: 'New', picture: 'data:image/jpeg;base64,AAAA' }, 'bad_picture'],
            [{ displayName: 'New', picture: url(Buffer.from('not a png at all, really')) }, 'bad_picture'],
            [{ displayName: 'New', picture: url(png(30_000, 30_000)) }, 'bad_picture'],
            [{ displayName: 'New', picturePath: 'relative.png' }, 'bad_picture'],
            [{ displayName: 'New', picturePath: link }, 'bad_picture'],
            [{ picture: url(small), picturePath: link }, 'bad_request']
        ]
        for (const [input, expected] of refused) expect(await code(() => save(input)), JSON.stringify(input).slice(0, 60)).toBe(expected)
        expect(fs.readFileSync(path.join(home, 'bot.json'), 'utf-8')).toBe(before)
        expect(fs.existsSync(path.join(home, BOT_PICTURE_FILES.png))).toBe(false)

        fs.symlinkSync(path.join(root, 'real.png'), path.join(home, BOT_PICTURE_FILES.png))
        expect(readBotProfile(home).picture).toBeUndefined()
        expect(await code(() => save({ displayName: 'New', picture: url(small) }))).toBe('not_plain')
        expect(fs.readFileSync(path.join(root, 'real.png')).equals(small)).toBe(true)
        fs.writeFileSync(path.join(home, 'bot.json'), '{ broken')
        expect(await code(() => save({ displayName: 'New' }))).toBe('not_editable')
        expect(readBotProfile(home)).toEqual({})
    })

    test('a GIF is kept as it came, whatever its name; it and a PNG replace each other', async () => {
        const gif = faceGif({ size: 96, frames: 6 })
        expect(gifShape(gif)).toEqual({ width: 96, height: 96, frames: 6 })
        expect(gifShape(gif.subarray(0, gif.length - 1))).toEqual({ width: 96, height: 96, frames: 6 })
        await save({ picture: url(small) })
        const still = readBotProfile(home).picture

        const misnamed = path.join(root, 'face.png')
        fs.writeFileSync(misnamed, gif)
        await save({ picturePath: misnamed }, () => { throw new Error('a GIF is never made small') })
        expect(fs.readFileSync(path.join(home, BOT_PICTURE_FILES.gif)).equals(gif)).toBe(true)
        expect(fs.existsSync(path.join(home, BOT_PICTURE_FILES.png))).toBe(false)
        const { bytesOf, ...view } = botPictureView(home)!
        expect(bytesOf.equals(gif)).toBe(true)
        expect(view).toEqual({ revision: readBotProfile(home).picture, type: 'gif', width: 96, height: 96, frames: 6, bytes: gif.length, file: path.join(home, 'avatar.gif') })
        expect(view.revision).not.toBe(still)

        // a PNG sent under a GIF's name is a PNG
        await save({ picture: url(small).replace('image/png', 'image/gif') })
        expect(fs.readdirSync(home).filter((name) => name.startsWith('avatar'))).toEqual(['avatar.png'])
        await save({ picture: `data:image/png;base64,${gif.toString('base64')}` })
        expect(fs.readdirSync(home).filter((name) => name.startsWith('avatar'))).toEqual(['avatar.gif'])
        await save({ picture: null })
        expect(readBotProfile(home)).toEqual({})
    })

    test('a GIF past a limit, or cut off, is refused with why and what was there stays', async () => {
        await save({ picture: url(small) })
        const why = async (gif: Buffer): Promise<string> => {
            try {
                await save({ displayName: 'New', picture: `data:image/gif;base64,${gif.toString('base64')}` })
                return 'saved'
            } catch (error) {
                expect((error as { code?: string }).code).toBe('bad_picture')
                return (error as Error).message
            }
        }
        expect(await why(noiseGif(600, 1, 100))).toMatch(/: 600×600px\. Use one up to 512×512px, 2 MB and 300 frames\. Nothing was changed\.$/)
        expect(await why(faceGif({ size: 16, frames: 301 }))).toContain(': 301 frames. Use one up to')
        const heavy = noiseGif(520, 9, 100, 256)
        expect(heavy.length).toBeGreaterThan(2 * 1024 * 1024)
        expect(await why(heavy)).toMatch(/: 520×520px, \d\.\d MB\. Use/)
        expect(await why(faceGif({ size: 96 }).subarray(0, 3000))).toContain('damaged or cut off')
        expect(readBotPicture(home)?.bytes.equals(small)).toBe(true)
        expect(readBotProfile(home).displayName).toBeUndefined()
        // one put there by hand past a limit is not drawn
        fs.rmSync(path.join(home, 'avatar.png'))
        fs.writeFileSync(path.join(home, 'avatar.gif'), noiseGif(600, 1, 100))
        expect(readBotPicture(home)).toBeNull()
    })

    test('names: one plain line, the person\'s own session name wins', () => {
        expect(cleanBotDisplayName('a\u202eb\tc')).toBe('a b c')
        expect(cleanBotDisplayName('👨‍👩‍👧 가족')).toBe('👨‍👩‍👧 가족')
        expect(readableBotProfile({ displayName: 3, picture: '../x' })).toEqual({})
        const bot = { name: 'event', displayName: '이벤트' }
        expect(botSessionTitle('event', bot)).toBe('이벤트')
        expect(botSessionTitle('My event work', bot)).toBe('My event work')
        expect(botSessionTitle('event', { name: 'event' })).toBe('event')
        expect(botSessionTitle('event', undefined)).toBe('event')
    })

    test('another Mac\'s bots: checked again, the picture asked once per version, saved there', async () => {
        const host = { hostId: 'h-mini', name: 'Mini', target: 'mini' }
        let version = 'v1'
        const gif = `data:image/gif;base64,${faceGif({ size: 48, frames: 3 }).toString('base64')}`
        let answer: unknown = { picture: gif }
        const calls: string[] = []
        const bots = new RemoteBots({
            hosts: () => [host as never],
            apiOn: () => true,
            show: async () => true,
            call: async (_host, request) => {
                calls.push(`${request.method} ${request.path}`)
                const body = request.path === '/v1/bots' ? { bots: [{ name: 'event', displayName: ' 이벤트 ', picture: version, sessionId: 's-1' }] } : request.method === 'POST' ? { bot: {} } : answer
                return { status: 200, body: Buffer.from(JSON.stringify(body)) }
            }
        })
        expect((await bots.list())[0].bots[0]).toMatchObject({ name: 'event', displayName: '이벤트', picture: 'v1' })
        expect(bots.shownBotOf('mini', 's-1')?.displayName).toBe('이벤트')
        const reads = (): number => calls.filter((call) => call.endsWith('/picture')).length
        expect(await bots.picture('h-mini', 'event')).toBe(gif)
        await bots.picture('h-mini', 'event')
        expect(reads()).toBe(1)
        version = 'v2'
        answer = { picture: 'javascript:alert(1)' }
        await bots.list()
        expect(await bots.picture('h-mini', 'event')).toBeNull()
        expect(reads()).toBe(2)
        expect(await bots.saveProfile('h-mini', 'event', { displayName: 'E', other: 1 })).toEqual({ ok: true })
        expect(calls).toContain('POST /v1/bots/event/profile')
        expect(parseRemoteBots({ bots: [{ name: 'a', displayName: {}, picture: 'A/B' }] })[0]).toEqual({ name: 'a', sessionId: null, needsYou: 0, openItems: 0 })
    })
})

test.describe('T985 the documents an answer draws', () => {
    test('whole paths, in order, once', () => {
        const answer = [
            '| 문서 | 내용 |', '|---|---|', '| `/tmp/a/one.html` | 첫째 |', '| ~/reports/two.HTML | 둘째 |', '',
            'See /tmp/a/one.html again, [three](/tmp/a/three.htm) and **/tmp/a/four.html**.',
            'Changed `src/renderer/index.html`, ./x.html and `/tmp/a/one.html:42`; notes are in /tmp/a/notes.md.',
            '```', '/tmp/a/in-code.html', '```'
        ].join('\n')
        expect(answerDocuments(answer, '/Users/me')).toEqual(['/tmp/a/one.html', '/Users/me/reports/two.HTML', '/tmp/a/three.htm', '/tmp/a/four.html'])
        expect(answerDocuments(answer, undefined)).toEqual(['/tmp/a/one.html', '/tmp/a/three.htm', '/tmp/a/four.html'])
        // the links a chat shows are what they were
        const shown = mentionedPaths([{ role: 'assistant', ts: null, parts: [{ kind: 'text', text: answer }] } as never], '/work', '/Users/me')
        for (const link of ['/tmp/a/one.html', '/work/src/renderer/index.html', '/tmp/a/notes.md']) expect([...shown], link).toContain(link)
    })

    test('off unless turned on, and only the person turns it on', () => {
        expect(chatPreferencesOf({}).inlineDocuments).toBe(false)
        expect(chatPreferencesOf({ showDocumentsInChat: true }).inlineDocuments).toBe(true)
        expect(SETTING_RULES.showDocumentsInChat.access).toBe('locked')
    })
})
