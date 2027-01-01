import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

const ENTRY = `
import { createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { Composer } from '@r/components/ChatView/Composer'

const PNG = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
    0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196,
    137, 0, 0, 0, 13, 73, 68, 41, 84, 120, 156, 99, 248, 255, 255, 63,
    0, 5, 254, 2, 254, 167, 53, 129, 132, 0, 0, 0, 0, 73, 69, 78,
    68, 174, 66, 96, 130
])

const pendingSends: Array<() => void> = []
const pendingUploads = new Map<string, (result: { status: 'attached'; path: string }) => void>()
let sendMode: 'queue' | 'instant-reject' = 'queue'
const holdUploads = new Set<string>()
let mountKey = 0

const transport = {
    listCommands: async () => [],
    searchFiles: async () => [],
    attachFile: async (_sessionId: string, file: File) => {
        if (holdUploads.has(file.name)) {
            return new Promise((resolve) => {
                pendingUploads.set(file.name, resolve)
            })
        }
        return { status: 'attached' as const, path: '/tmp/' + file.name }
    }
}

const box = createRef<any>()
const common = {
    transport,
    agentName: 'Claude',
    codex: false,
    working: false,
    promptOptions: null,
    pendingPick: false,
    autoFocus: false,
    preferences: {},
    onPick() {},
    onConfirmPick() {},
    onCancelPick() {},
    onInterrupt: async () => null,
    onSend: () => {
        if (sendMode === 'instant-reject') {
            return Promise.resolve({ status: 'rejected' as const, reason: 'not_submitted' as const, message: 'It did not go in.' })
        }
        return new Promise((resolve) => {
            pendingSends.push(() => resolve({ status: 'rejected' as const, reason: 'not_submitted' as const, message: 'It did not go in.' }))
        })
    }
}

const makeFile = (name: string, kind: 'image' | 'text' = 'image'): File =>
    kind === 'image' ? new File([PNG], name, { type: 'image/png' }) : new File(['hello'], name, { type: 'text/plain' })

const root = createRoot(document.getElementById('root')!)
root.render(<i />)

const reports: string[][] = []
Object.assign(window, {
    reports,
    api: { reportChatDrafts: (ids: string[]) => void reports.push(ids) },
    draw: (session: string) => {
        pendingSends.length = 0
        pendingUploads.clear()
        holdUploads.clear()
        sendMode = 'queue'
        mountKey++
        root.render(<div data-testid="host" data-session={session}><Composer key={mountKey} ref={box} sessionId={session} {...common} /></div>)
    },
    switchSession: (session: string) => {
        root.render(<div data-testid="host" data-session={session}><Composer key={mountKey} ref={box} sessionId={session} {...common} /></div>)
    },
    setSendMode: (mode: 'queue' | 'instant-reject') => {
        sendMode = mode
    },
    holdUpload: (name: string) => {
        holdUploads.add(name)
    },
    finishUpload: (name: string) => {
        const resolve = pendingUploads.get(name)
        pendingUploads.delete(name)
        holdUploads.delete(name)
        resolve?.({ status: 'attached', path: '/tmp/' + name })
    },
    attach: (name: string, kind: 'image' | 'text' = 'image') => {
        box.current.addFiles([makeFile(name, kind)])
    },
    attachAndRefuse: (name: string, kind: 'image' | 'text', index: number) => {
        box.current.addFiles([makeFile(name, kind)])
        pendingSends[index]?.()
    },
    refuseInOrder: (indices: number[]) => {
        for (const index of indices) pendingSends[index]?.()
    }
})
`

interface PageApi {
    reports: string[][]
    draw(session: string): void
    switchSession(session: string): void
    setSendMode(mode: 'queue' | 'instant-reject'): void
    holdUpload(name: string): void
    finishUpload(name: string): void
    attach(name: string, kind?: 'image' | 'text'): void
    attachAndRefuse(name: string, kind: 'image' | 'text', index: number): void
    refuseInOrder(indices: number[]): void
}

let view: ComponentPage
let session = ''
let count = 0

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})

test.beforeEach(async () => {
    await view.page.reload()
    session = `t2044-${count++}`
    await view.page.evaluate((id) => (window as unknown as PageApi).draw(id), session)
    await expect(view.page.getByTestId('chat-composer')).toBeVisible()
})

test.afterAll(async () => view.close())

const composer = () => view.page.getByTestId('chat-composer')
const attachments = () => view.page.getByTestId('chat-attachment')
const attachmentNames = (): Promise<string[]> =>
    attachments().locator('.chat-attachment-name').allTextContents()

const attachReady = async (name: string, kind: 'image' | 'text' = 'image'): Promise<void> => {
    await view.page.evaluate(([file, fileKind]) => (window as unknown as PageApi).attach(file, fileKind as 'image' | 'text'), [name, kind])
    const tile = attachments().filter({ hasText: name })
    await expect(tile).toHaveAttribute('data-state', 'ready')
    if (kind === 'image') {
        await expect(tile.locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
    }
}

const sendWithFile = async (name: string, words: string): Promise<void> => {
    await attachReady(name)
    if (words) await composer().fill(words)
    await composer().press('Enter')
    await expect(composer()).toHaveValue('')
    await expect(attachments()).toHaveCount(0)
}

test('T2044 two refused messages with files in the same tick keep both files in returned-text order (first then second)', async () => {
    await sendWithFile('first.png', 'first message')
    await sendWithFile('second.png', 'second message')

    await view.page.evaluate(() => (window as unknown as PageApi).refuseInOrder([0, 1]))

    await expect(composer()).toHaveValue('second message\n\nfirst message')
    await expect(attachments()).toHaveCount(2)
    expect(await attachmentNames()).toEqual(['second.png', 'first.png'])
    await expect(attachments().nth(0).locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
    await expect(attachments().nth(1).locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
})

test('T2044 two refused messages with files in the same tick keep sent order when second refuses first', async () => {
    await sendWithFile('first.png', 'first message')
    await sendWithFile('second.png', 'second message')

    await view.page.evaluate(() => (window as unknown as PageApi).refuseInOrder([1, 0]))

    await expect(composer()).toHaveValue('first message\n\nsecond message')
    await expect(attachments()).toHaveCount(2)
    expect(await attachmentNames()).toEqual(['first.png', 'second.png'])
    await expect(attachments().nth(0).locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
    await expect(attachments().nth(1).locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
})

test('T2044 two file-only messages refused in the same tick keep both files without overwriting', async () => {
    await sendWithFile('only-a.png', '')
    await sendWithFile('only-b.png', '')

    await view.page.evaluate(() => (window as unknown as PageApi).refuseInOrder([0, 1]))

    await expect(composer()).toHaveValue('')
    await expect(attachments()).toHaveCount(2)
    expect(await attachmentNames()).toEqual(['only-b.png', 'only-a.png'])
    await expect(attachments().nth(0).locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
    await expect(attachments().nth(1).locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
})

test('T2044 a message refused before the box re-renders does not duplicate its file', async () => {
    await view.page.evaluate(() => (window as unknown as PageApi).setSendMode('instant-reject'))
    await attachReady('instant.png')
    await composer().fill('quick')
    await composer().press('Enter')

    await expect(composer()).toHaveValue('quick')
    await expect(attachments()).toHaveCount(1)
    expect(await attachmentNames()).toEqual(['instant.png'])
    await expect(attachments().nth(0).locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
})

test('T2044 two same-tick refusals preserve files and text added in the meantime', async () => {
    await sendWithFile('first.png', 'first')
    await sendWithFile('second.png', 'second')
    await attachReady('draft.png')
    await composer().fill('draft')

    await view.page.evaluate(() => (window as unknown as PageApi).refuseInOrder([1, 0]))

    await expect(composer()).toHaveValue('first\n\nsecond\n\ndraft')
    await expect(attachments()).toHaveCount(3)
    expect(await attachmentNames()).toEqual(['first.png', 'second.png', 'draft.png'])
    await expect(attachments().nth(0).locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
    await expect(attachments().nth(1).locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
    await expect(attachments().nth(2).locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
})

test('T2044 a refusal in the same tick as a new upload keeps the upload running until it finishes', async () => {
    await sendWithFile('first.png', 'first')
    await view.page.evaluate(() => (window as unknown as PageApi).holdUpload('uploading.txt'))

    await view.page.evaluate(() => (window as unknown as PageApi).attachAndRefuse('uploading.txt', 'text', 0))

    await expect(composer()).toHaveValue('first')
    await expect(attachments()).toHaveCount(2)
    expect(await attachmentNames()).toEqual(['first.png', 'uploading.txt'])
    await expect(attachments().nth(0)).toHaveAttribute('data-state', 'ready')
    await expect(attachments().nth(1)).toHaveAttribute('data-state', 'attaching')

    await view.page.evaluate(() => (window as unknown as PageApi).finishUpload('uploading.txt'))

    await expect(attachments()).toHaveCount(2)
    expect(await attachmentNames()).toEqual(['first.png', 'uploading.txt'])
    await expect(attachments().nth(1)).toHaveAttribute('data-state', 'ready')
})

test('T2044 a single refused message restores its text, file, and preview', async () => {
    await sendWithFile('solo.png', 'solo')

    await view.page.evaluate(() => (window as unknown as PageApi).refuseInOrder([0]))

    await expect(composer()).toHaveValue('solo')
    await expect(attachments()).toHaveCount(1)
    expect(await attachmentNames()).toEqual(['solo.png'])
    await expect(attachments().nth(0).locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
})

test('T2044 a refused message while typing the next one puts its text and file before the new draft', async () => {
    await sendWithFile('first.png', 'first')
    await attachReady('next.png')
    await composer().fill('next')

    await view.page.evaluate(() => (window as unknown as PageApi).refuseInOrder([0]))

    await expect(composer()).toHaveValue('first\n\nnext')
    await expect(attachments()).toHaveCount(2)
    expect(await attachmentNames()).toEqual(['first.png', 'next.png'])
})

test('T2044 switching sessions before refusal keeps the files in the original session draft', async () => {
    const other = `${session}-other`
    await sendWithFile('secret.png', 'for session A')

    await view.page.evaluate((id) => (window as unknown as PageApi).switchSession(id), other)
    await expect(view.page.getByTestId('host')).toHaveAttribute('data-session', other)
    await view.page.evaluate(() => (window as unknown as PageApi).refuseInOrder([0]))

    await expect(composer()).toHaveValue('')
    await expect(attachments()).toHaveCount(0)

    await view.page.evaluate((id) => (window as unknown as PageApi).switchSession(id), session)
    await expect(view.page.getByTestId('host')).toHaveAttribute('data-session', session)
    await expect(composer()).toHaveValue('@/tmp/secret.png for session A')
    await expect(attachments()).toHaveCount(0)
})

test('T2212 the app hears of a session whose Chat box holds only a file, also from another session, until it is taken off or sent', async () => {
    const held = () => view.page.evaluate((id) => (window as unknown as PageApi).reports.at(-1)?.includes(id), session)
    await attachReady('only.png')
    await expect.poll(held).toBe(true)
    await attachments().getByRole('button').click()
    await expect.poll(held).toBe(false)

    await attachReady('sent.png')
    await expect.poll(held).toBe(true)
    await composer().press('Enter')
    await expect.poll(held).toBe(false)
    await view.page.evaluate(() => (window as unknown as PageApi).refuseInOrder([0]))
    await expect.poll(held).toBe(true)
    await view.page.evaluate((id) => (window as unknown as PageApi).switchSession(id), `${session}-other`)
    await expect(attachments()).toHaveCount(0)
    expect(await held(), 'another session is on screen').toBe(true)
    await view.page.evaluate((id) => (window as unknown as PageApi).switchSession(id), session)
    await attachments().getByRole('button').click()
    await expect.poll(held).toBe(false)
})
