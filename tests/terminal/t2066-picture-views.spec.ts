import { expect, test, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { withQuotes, withReply } from '../../src/shared/replyTo'
import { fileMention, splitFilePaths } from '../../src/renderer/src/components/ChatView/chatLib'
import { mentionedPaths } from '../../src/renderer/src/components/ChatView/chatMentions'
import { openComponentPage } from './fixtures/component-page'
import { REPO_ROOT } from './helpers'

const png = fs.readFileSync(path.join(REPO_ROOT, 'tests/fixtures/phone-doc/a.png')).toString('base64')
const stored = '/var/folders/demo/T/climanager-chat/2026-12-30/1798589000000-abcdef00.png'
const upload = '/Users/test/.climanager/chat-attachments/2026-12-30/1798589000000-abcdef01.png'

const aliases = ['@/components/Button.tsx', '@scope/pkg/a.ts', '@src/app.ts', 'foo@/bar/a.ts']

test('T2066 only an uploaded picture leaves its @ outside the link', () => {
    expect(splitFilePaths(`before @${upload}\nafter`)).toEqual(['before @', { path: upload }, '\nafter'])
    expect(splitFilePaths(`@${upload}`)).toEqual(['@', { path: upload }])
    const other = [
        ...aliases, upload, `@${stored}`,
        '@' + upload.replace('2026-12-30', '2026-1-2'),
        '@' + upload.replace('1798589000000', '179858900000'),
        '@' + upload.replace('abcdef01', 'abcdef0z'),
        '@' + upload.replace('.png', '.svg'),
        '@' + upload.replace('/test/', '/test/../')
    ]
    for (const target of other) expect(splitFilePaths(target), target).toEqual([{ path: target }])
})

test('T2066 the uploaded picture replaces one named path without adding another', () => {
    const cwd = '/~/project'
    const named = (text: string) => mentionedPaths([{ role: 'user', ts: null, parts: [{ kind: 'text', text }] }], cwd, '/~')
    const others = aliases.map(alias => `${cwd}/${alias}`)
    const message = `@${upload}\n${aliases.join(' ')}`
    const targets = named(message)
    expect(targets.has(`${cwd}/@${upload}`)).toBe(false)
    expect(targets).toEqual(new Set([upload, ...others]))
    expect(targets).toEqual(named(message.slice(1)))
})

test('T2066 quote text cannot name a file but the message and comment target can', () => {
    const named = (text: string) => mentionedPaths([{ role: 'user', ts: null, parts: [{ kind: 'text', text }] }], '/work', '/home/test')
    const card = (path: string, quote: string, words = '') => withQuotes({ comment: { path, section: null, quote } }, words)
    for (const quote of [upload, '@' + upload]) {
        const reply = { at: null, quote }
        expect.soft(named(withReply(reply, 'Only words'))).toEqual(new Set())
        expect.soft(named(withReply(reply, 'see docs/note.md'))).toEqual(new Set(['/work/docs/note.md']))
        expect.soft(named(card('docs/report.md', quote))).toEqual(new Set(['/work/docs/report.md']))
        expect(named(withReply({ at: null, quote: 'Only words' }, quote))).toEqual(new Set([upload]))
    }
})

test('T2066 a comment path with a control character names no files', () => {
    for (const separator of ['\n', '\t', '\u0000', '\u001f', '\u007f']) {
        const path = 'docs/report.md' + separator + '/work/other.md'
        const text = withQuotes({ comment: { path, section: null, quote: 'A line' } }, '')
        expect(mentionedPaths([{ role: 'user', ts: null, parts: [{ kind: 'text', text }] }], '/work', '/home/test')).toEqual(new Set())
    }
})

test('T2066 comment targets keep the existing file link rules', () => {
    const named = (text: string) => mentionedPaths([{ role: 'user', ts: null, parts: [{ kind: 'text', text }] }], '/work', '/home/test')
    for (const path of ['docs/report.md', '~/docs/report.md', '/work/docs/report.md', '/work/my notes.md', '/work/my folder/report.md']) {
        const text = withQuotes({ comment: { path, section: null, quote: 'A line' } }, '')
        expect(named(text), path).toEqual(named(path))
        if (process.env.T2066_SHOTS) console.log('CARD', path, JSON.stringify([...named(text)]))
    }
})

function pictures(script: string) {
    return openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import * as context from '@r/components/ChatView/chatContext'
        import { UserParts } from '@r/components/ChatView/TurnParts'
        import { ChatTurn } from '@r/components/ChatView/ChatTurn'
        import { ChatFind, findInTurns } from '@r/components/ChatView/ChatFind'
        import '@r/components/ChatView/chat.css'

        const image = 'data:image/png;base64,${png}'
        const reads = window.reads = []
        const root = createRoot(document.getElementById('root'))
        function chat(sessionId, ...texts) {
            const transport = {
                getImage: async () => null,
                remoteAttachmentUrl: async (id, path) => {
                    reads.push([id, path])
                    return read(id, path)
                }
            }
            const enqueue = context.remotePictureReader?.(transport, sessionId)
            const actions = {
                sessionId, remoteHost: sessionId, transport, canOpenPaths: true,
                openPath: path => window.toMain(path), openTitle: path => path,
                openSessionLink: uri => window.toMain(uri),
                remoteAttachmentUrl: enqueue && ((path, signal) => {
                    window.queued?.push(path)
                    return enqueue(path, signal)
                })
            }
            return <context.ChatActionsContext.Provider value={actions}>
                <div className="chat-turn" id={sessionId}>
                    {typeof texts[0] === 'string' ? <UserParts parts={texts.map(text => ({kind: 'text', text}))} /> : texts[0]}
                </div>
            </context.ChatActionsContext.Provider>
        }
        ${script}
    `, { appStyles: true })
}

const calls = (page: Page) => page.evaluate(() => (window as unknown as { reads: string[][] }).reads)

for (const [home, suffix] of [['/home/team!/work', '/work'], ['/home/my home', 'home']]) {
    test(`T2066 a truncated upload from ${home} stays a link`, async () => {
        const message = fileMention(upload.replace('/Users/test', home))
        const view = await pictures(`
            const read = () => image
            root.render(chat('studio', ${JSON.stringify(message)}))
        `)
        try {
            const bubble = view.page.getByTestId('chat-user-text')
            await expect(bubble).toHaveText(message)
            await expect(bubble.getByTestId('chat-file-link')).toHaveText(upload.replace('/Users/test', suffix), { timeout: 1500 })
            expect(await calls(view.page)).toEqual([])
        } finally {
            await view.close()
        }
    })
}

test('T2066 only a separate @ upload starts an automatic read', async () => {
    const view = await pictures(`
        const read = () => image
        root.render(chat('studio', '${upload}', '(@${upload})', 'climanager://session/1a2b3c4d@${upload}', 'see @${upload}'))
    `)
    try {
        const bubbles = view.page.getByTestId('chat-user-text')
        await expect(bubbles.last().locator('img')).toBeVisible()
        await expect(view.page.getByTestId('chat-file-link')).toHaveCount(3, { timeout: 1500 })
        expect(await calls(view.page)).toEqual([['studio', upload]])
    } finally {
        await view.close()
    }
})

test('T2066 a new conversation in the same terminal starts a fresh picture read', async () => {
    const view = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import { ChatView } from '@r/components/ChatView'
        import '@r/assets/index.css'
        const turns = [{ role: 'user', ts: null, parts: [{kind:'text', text:'@${upload}'}] }]
        let conversationId = 'first'
        window.reads = []
        window.api = new Proxy({}, { get: () => () => () => {} })
        const transport = {
            subscribe: (_, change) => {
                window.resume = () => { conversationId = 'second'; change() }
                return () => {}
            },
            getConversation: async sessionId => ({ sessionId, conversationId, remoteHost: 'studio', turns,
                totalTurns: 1, agent: 'claude', working: false, queued: [], revision: conversationId === 'first' ? 1 : 2 }),
            listCommands: async () => [], listBackgroundTasks: async () => ({ tasks: [] }),
            fetchRemoteFile: async () => null,
            remoteAttachmentUrl: async (id, path) => {
                window.reads.push([id, path])
                return conversationId === 'first' ? new Promise(() => {}) : 'data:image/png;base64,${png}'
            }
        }
        createRoot(document.getElementById('root')).render(<div style={{position:'fixed', inset:0}}>
            <ChatView sessionId="river" transport={transport} onOpenTerminal={() => {}} />
        </div>)
    `, { appStyles: true })
    try {
        const { page } = view
        await expect.poll(() => calls(page)).toEqual([['river', upload]])
        await page.evaluate(() => (window as unknown as { resume(): void }).resume())
        await expect.poll(() => calls(page), { timeout: 2500 }).toEqual([['river', upload], ['river', upload]])
        await expect(page.getByTestId('chat-user-text').locator('img')).toBeVisible()
    } finally {
        await view.close()
    }
})

test('T2066 a temporary Mac attachment keeps its chip, words and click target', async () => {
    const view = await pictures(`
        const read = () => image
        root.render(chat('studio', '@${stored} look at this'))
    `)
    try {
        const bubble = view.page.getByTestId('chat-user-text')
        await bubble.getByTestId('chat-attachment-chip').click({ timeout: 2000 })
        expect(await calls(view.page)).toEqual([])
        await expect.poll(() => view.received()).toHaveLength(1)
        const words = await bubble.evaluate(node => {
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
            const parts = []
            while (walker.nextNode()) parts.push(walker.currentNode.textContent?.trim())
            return parts.filter(Boolean).join(' ')
        })
        expect({ words, chips: await bubble.getByTestId('chat-attachment-chip').count(), opened: (await view.received())[0][0] })
            .toEqual({ words: 'Attached image png look at this', chips: 1, opened: stored })
    } finally {
        await view.close()
    }
})

test('T2066 a failed picture link retries only on re-entry', async () => {
    const view = await pictures(`
        const read = () => reads.length === 1 ? null : image
        root.render(<div id="scroll" style={{height: 220, overflow: 'auto'}}>
            {chat('studio', '@${upload}')}
            <div style={{height: 1200}} />
        </div>)
    `)
    try {
        const { page } = view
        const bubble = page.getByTestId('chat-user-text')
        await expect.poll(() => calls(page)).toEqual([['studio', upload]])
        const fallback = bubble.getByTestId('chat-file-link')
        await expect(fallback).toHaveText(upload)
        await fallback.click()
        await expect.poll(() => view.received()).toEqual([[upload]])
        const scroll = page.locator('#scroll')
        await scroll.evaluate(el => { el.scrollTop = el.scrollHeight })
        await expect(bubble).not.toBeInViewport()
        expect(await calls(page)).toHaveLength(1)
        await scroll.evaluate(el => { el.scrollTop = 0 })
        await expect(bubble.locator('img')).toBeVisible()
        expect(await calls(page)).toEqual([['studio', upload], ['studio', upload]])
    } finally {
        await view.close()
    }
})

test('T2066 only a stored picture name replaces a file link', async () => {
    const paths = [
        upload.replace('1798589000000-abcdef01.png', 'notes.png'),
        upload.replace('2026-12-30', 'other'),
        upload.replace('.png', '.svg'),
        upload.replace('/test/', '/test/../'),
        upload
    ]
    const view = await pictures(`
        const read = () => image
        root.render(chat('studio', ${JSON.stringify(paths.map(fileMention).join(' '))}))
    `)
    try {
        await expect(view.page.locator('img')).toBeVisible()
        expect(await calls(view.page)).toEqual([['studio', upload]])
        expect(await view.page.getByTestId('chat-file-link').allTextContents()).toEqual(paths.slice(0, -1).map(fileMention))
    } finally {
        await view.close()
    }
})

test('T2066 a late API mark keeps the same picture', async () => {
    const view = await pictures(`
        const read = () => image
        const parts = [{kind: 'text', text: '@${upload}'}]
        const show = via => root.render(chat('studio', <ChatTurn turn={{role:'user',ts:null,parts,via}} index={0} agent="claude" />))
        show()
        window.mark = () => show({kind: 'api', from: 'another session'})
    `)
    try {
        const { page } = view
        await expect(page.locator('img')).toBeVisible()
        await page.evaluate(() => (window as unknown as { mark(): void }).mark())
        await expect(page.getByTestId('chat-api-mark')).toBeVisible()
        await expect(page.locator('img')).toHaveCount(1, { timeout: 1500 })
        expect(await calls(page)).toEqual([['studio', upload]])
    } finally {
        await view.close()
    }
})

test('T2066 a failed picture keeps the keyboard on its link', async () => {
    const view = await pictures(`
        const read = () => new Promise(resolve => window.fail = () => resolve(null))
        root.render(chat('studio', '@${upload}'))
    `)
    try {
        const { page } = view
        await expect.poll(() => calls(page)).toHaveLength(1)
        await page.keyboard.press('Tab')
        await expect(page.getByTestId('chat-attachment-image')).toBeFocused()
        await page.evaluate(() => (window as unknown as { fail(): void }).fail())
        await expect(page.getByTestId('chat-file-link')).toBeFocused({ timeout: 1500 })
        await page.keyboard.press('Enter')
        await expect.poll(() => view.received()).toEqual([[upload]])
    } finally {
        await view.close()
    }
})

test('T2066 Find counts the fallback link but skips the picture path', async () => {
    const view = await pictures(`
        const read = session => session === 'ok' ? image : null
        root.render(<>{chat('ok', '@${upload}')}{chat('failed', '@${upload}')}</>)
        window.matches = () => findInTurns(document.body, 'abcdef01.png').map(r => r.startContainer.parentElement.closest('.chat-turn').id)
    `)
    try {
        const { page } = view
        await expect(page.locator('#ok img')).toBeVisible()
        await expect(page.locator('#failed .chat-file-link')).toBeVisible()
        expect(await page.evaluate(() => (window as unknown as { matches(): string[] }).matches())).toEqual(['failed'])
    } finally {
        await view.close()
    }
})

test('T2066 Find does not join words across a picture', async () => {
    const view = await pictures(`
        const read = () => image
        root.render(chat('studio', 'before @${upload} after'))
        window.matches = () => findInTurns(document.body, 'before  after').length
    `)
    try {
        await expect(view.page.locator('img')).toBeVisible()
        expect(await view.page.evaluate(() => (window as unknown as { matches(): number }).matches())).toBe(0)
    } finally {
        await view.close()
    }
})

test('T2066 open Find counts a link as soon as the picture fails', async () => {
    const view = await pictures(`
        const read = () => new Promise(resolve => window.fail = () => resolve(null))
        const scroller = {current: null}
        root.render(<><div ref={scroller}>{chat('studio', '@${upload}')}</div>
            <ChatFind scroller={scroller} version={1} focusKey={1} partial={false} onClose={() => {}} /></>)
    `)
    try {
        const { page } = view
        await expect.poll(() => calls(page)).toHaveLength(1)
        await page.getByTestId('chat-find-input').fill('abcdef01.png')
        const count = page.getByTestId('chat-find-count')
        await expect(count).toHaveText('No match')
        await page.evaluate(() => (window as unknown as { fail(): void }).fail())
        await expect(page.getByTestId('chat-file-link')).toBeVisible()
        await expect(count).toHaveText('1 / 1', { timeout: 1500 })
    } finally {
        await view.close()
    }
})

test('T2066 Find keeps the third match when the same text node grows', async () => {
    const view = await pictures(`
        const scroller = {current: null}
        const show = text => root.render(<><div ref={scroller}><div className="chat-turn">{text}</div></div>
            <ChatFind scroller={scroller} version={text} focusKey={1} partial={false} onClose={() => {}} /></>)
        show('the one the two the three')
        window.extend = () => show('the one the two the three and more')
    `)
    try {
        const { page } = view
        const input = page.getByTestId('chat-find-input')
        const count = page.getByTestId('chat-find-count')
        await input.fill('the')
        await input.press('Shift+Enter')
        await expect(count).toHaveText('3 / 3')
        await page.evaluate(() => (window as unknown as { extend(): void }).extend())
        await expect(page.locator('.chat-turn')).toContainText('and more')
        await expect(count).toHaveText('3 / 3', { timeout: 1500 })
    } finally {
        await view.close()
    }
})

test('T2066 Find keeps the selected text when an earlier picture becomes a link', async () => {
    const view = await pictures(`
        const read = () => new Promise(resolve => window.fail = () => resolve(null))
        const scroller = {current: null}
        root.render(<><div ref={scroller}>{chat('studio', '@${upload}', 'png then png')}</div>
            <ChatFind scroller={scroller} version={1} focusKey={1} partial={false} onClose={() => {}} /></>)
    `)
    try {
        const { page } = view
        await expect.poll(() => calls(page)).toHaveLength(1)
        const input = page.getByTestId('chat-find-input')
        const count = page.getByTestId('chat-find-count')
        await input.fill('png')
        await input.press('Enter')
        await expect(count).toHaveText('2 / 2')
        const selected = () => page.evaluate(() => {
            const highlights = CSS.highlights as unknown as Map<string, Set<Range>>
            const range = highlights.get('chat-find-current')?.values().next().value
            return range && [range.startContainer.textContent, range.startOffset]
        })
        await expect.poll(selected).toEqual(['png then png', 9])
        await page.evaluate(() => (window as unknown as { fail(): void }).fail())
        await expect(count).toHaveText('3 / 3', { timeout: 1500 })
        expect(await selected()).toEqual(['png then png', 9])
        await input.fill('pn')
        await expect(count).toHaveText('1 / 3')
    } finally {
        await view.close()
    }
})

test('T2066 returning twice to a pending picture shares one read and leaves room for the next', async () => {
    const next = upload.replace('abcdef01', 'abcdef02')
    const view = await pictures(`
        window.queued = []
        const held = new Promise(resolve => window.finish = () => resolve(image))
        const read = (_, path) => path === '${upload}' ? held : image
        root.render(<div id="scroll" style={{height: 140, overflow: 'auto'}}>
            <style>{'.chat-user-bubble {height: 300px}'}</style>
            {chat('studio', '@${upload}', '@${next}')}
        </div>)
    `)
    try {
        const { page } = view
        const scroll = (top: number) => page.locator('#scroll').evaluate((el, y) => { el.scrollTop = y }, top)
        const queued = () => page.evaluate(() => (window as unknown as { queued: string[] }).queued)
        await expect.poll(() => calls(page)).toEqual([['studio', upload]])
        for (const count of [2, 3]) {
            await scroll(150)
            await expect(page.getByTestId('chat-attachment-image').first()).not.toBeInViewport()
            await scroll(0)
            await expect.poll(queued).toHaveLength(count)
        }
        expect.soft(await calls(page)).toEqual([['studio', upload]])
        await scroll(300)
        await expect(page.getByTestId('chat-user-text').last().locator('img')).toBeVisible({ timeout: 1500 })
        await scroll(0)
        await expect.poll(queued).toHaveLength(5)
        await page.evaluate(() => (window as unknown as { finish(): void }).finish())
        await expect(page.getByTestId('chat-user-text').first().locator('img')).toBeVisible()
        expect(await calls(page)).toEqual([['studio', upload], ['studio', next]])
    } finally {
        await view.close()
    }
})

test('T2066 a slow first picture does not block the next visible picture', async () => {
    const next = upload.replace('abcdef01', 'abcdef02')
    const view = await pictures(`
        const read = (_, path) => path === '${upload}' ? new Promise(() => {}) : image
        root.render(<div style={{height: 160, overflow: 'auto'}}>
            <style>{'.chat-user-bubble {height: 240px}'}</style>
            {chat('studio', '@${upload}', '@${next}')}
        </div>)
    `)
    try {
        const { page } = view
        await expect.poll(() => calls(page)).toEqual([['studio', upload]])
        const last = page.getByTestId('chat-user-text').last()
        await last.evaluate(el => el.scrollIntoView({ block: 'start' }))
        await expect(last.locator('img')).toBeVisible({ timeout: 2000 })
        expect(await calls(page)).toEqual([['studio', upload], ['studio', next]])
    } finally {
        await view.close()
    }
})

test('T2066 a session link keeps the file limit separate on each side', async () => {
    const session = 'climanager://session/1a2b3c4d'
    const files = Array.from({ length: 500 }, (_, i) => `src/f${i}.ts`)
    const left = files.slice(0, 250).join(' ')
    const right = files.slice(250).join(' ')
    // Keep the picture out of the folded head. Only the expanded message is under test.
    const prefix = 'a\nb\nc\nd\n'
    const split = `${prefix}@${upload} ${left} ${session} ${right}`
    const over = `${prefix}@${upload} ${left} ${right}`
    const view = await pictures(`
        const read = () => null
        root.render(<>
            <style>{'.chat-user-bubble {max-height: 180px; overflow: auto}'}</style>
            {chat('studio', ...${JSON.stringify([split, over])})}
        </>)
    `)
    try {
        const { page } = view
        const bubbles = page.getByTestId('chat-user-text')
        const first = bubbles.first()
        await first.getByTestId('chat-user-fold').click()
        const links = first.getByTestId('chat-file-link')
        await expect(links).toHaveCount(501)
        expect(await links.allTextContents()).toEqual([upload, ...files])
        expect(await first.locator('[data-chat-message-words]').textContent()).toBe(split)
        await expect(first.getByTestId('chat-session-link')).toHaveText(session)
        await links.first().click()
        await expect.poll(() => view.received()).toEqual([[upload]])

        const second = bubbles.nth(1)
        await second.getByTestId('chat-user-fold').click()
        await expect(second.locator('[data-chat-message-words]')).toHaveText(over)
        await expect(second.getByTestId('chat-file-link')).toHaveCount(0)
        await expect(page.getByTestId('chat-attachment-image')).toHaveCount(0)
        expect(await calls(page)).toEqual([['studio', upload]])
    } finally {
        await view.close()
    }
})

test('T2066 an open chat reads up to three pictures and skips queued pictures offscreen', async () => {
    const paths = [1, 2, 3, 4, 5].map(n => upload.replace('abcdef01', 'abcdef0' + n))
    const held = paths.slice(0, 3)
    const [, , , skipped, current] = paths
    const view = await pictures(`
        window.queued = []
        const held = new Promise(resolve => window.finish = () => resolve(image))
        const read = (id, path) => id === 'slow' && ${JSON.stringify(held)}.includes(path) ? held : image
        root.render(<>
            <div style={{height: 160, overflow: 'auto'}}>
                <style>{'#slow .chat-user-bubble {height: 240px; max-width: 100%}'}</style>
                {chat('slow', '${held.map(fileMention).join(' ')}', '@${skipped}', '@${current}')}
            </div>
            {chat('fast', '@${upload}')}
        </>)
    `)
    try {
        const { page } = view
        const slow = async () => (await calls(page)).filter(([id]) => id === 'slow').map(([, path]) => path).sort()
        const queued = () => page.evaluate(() => (window as unknown as { queued: string[] }).queued)
        const show = (index: number) => page.locator('#slow .chat-user-bubble').nth(index).evaluate(el => el.scrollIntoView({ block: 'start' }))
        await expect(page.locator('#fast img')).toBeVisible()
        await expect.poll(slow, { timeout: 2000 }).toEqual(held)
        await show(1)
        await expect.poll(queued).toContain(skipped)
        await show(2)
        await expect.poll(queued).toContain(current)
        expect(await slow()).toEqual(held)
        await page.evaluate(() => (window as unknown as { finish(): void }).finish())
        await expect(page.locator('#slow img')).toHaveCount(1)
        expect(await slow()).toEqual([...held, current])
        await show(1)
        await expect(page.locator('#slow .chat-user-bubble').nth(1).locator('img')).toBeVisible()
        expect(await slow()).toEqual(paths)
    } finally {
        await view.close()
    }
})
