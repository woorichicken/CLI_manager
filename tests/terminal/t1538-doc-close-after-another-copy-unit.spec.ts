import { test, expect } from '@playwright/test'
import { DOC_PREVIEW_BRIDGE } from '../../src/main/docPreview'

/**
 * T1538 (unit) — comments typed in a document of the app are asked about when it closes, until a copy has them in it. A copy
 * of something else (a word of the text, the page's command button) does not count, also when the page has since drawn the
 * comment's field anew or emptied it. T175 has the question itself in the app.
 */

interface Field { nodeType: 1; tagName: string; type?: string; value: string; selectionStart: number; selectionEnd: number; isConnected: boolean }
type Handler = (event: Record<string, unknown>) => void

function openDocument() {
    const handlers: Record<string, Handler[]> = {}
    const listen = (type: string, handler: Handler): void => { (handlers[type] ??= []).push(handler) }
    const posted: Array<Record<string, unknown>> = []
    const clipboard = { writeText: (_text: string) => Promise.resolve() }
    let selected = ''
    const document: Record<string, unknown> = { addEventListener: listen, activeElement: null }
    new Function('window', 'document', 'location', 'parent', 'navigator', DOC_PREVIEW_BRIDGE)(
        { addEventListener: listen, getSelection: () => ({ toString: () => selected }) }, document,
        { pathname: '/tok/review.html', protocol: 'climanager-doc:', host: 'doc' },
        { postMessage: (message: Record<string, unknown>) => posted.push(message) }, { clipboard }
    )
    const fire = (type: string, event: Record<string, unknown>): void => (handlers[type] ?? []).forEach((handler) => handler({ isTrusted: true, defaultPrevented: false, ...event }))
    return {
        type(words: string, field: Field = { nodeType: 1, tagName: 'TEXTAREA', value: '', selectionStart: 0, selectionEnd: 0, isConnected: true }): Field {
            field.value = words
            fire('input', { target: field })
            return field
        },
        /** ⌘C on words of the page's text. */
        copyText(words: string): void {
            selected = words
            document.activeElement = { nodeType: 1, tagName: 'BODY' }
            fire('copy', {})
        },
        /** ⌘C in a field, or a button that selects one (often a hidden one made for it). */
        copyField(words: string, from = 0, to = words.length): void {
            selected = ''
            document.activeElement = { value: words, selectionStart: from, selectionEnd: to }
            fire('copy', {})
        },
        /** The page's own copy handler puts other words in than those selected. */
        copyHandled(words: string): void {
            fire('copy', { defaultPrevented: true, clipboardData: { getData: () => words } })
        },
        copyButton: (words: string) => clipboard.writeText(words),
        /** What the window was told last: closing asks. */
        asks: (): boolean => posted.filter((message) => 'dirty' in message).at(-1)?.dirty === true
    }
}

const FIRST = 'Use a brighter first photo.'
const SECOND = 'Put the price\n  under the "name".'

test('T1538 nothing typed, nothing asked', () => {
    const page = openDocument()
    expect(page.asks()).toBe(false)
    page.copyText('pnpm preview')
    expect(page.asks()).toBe(false)
})

test('T1538 a copy of something else does not take the comments', async () => {
    const page = openDocument()
    page.type(FIRST)
    page.copyText('Autumn')
    expect(page.asks()).toBe(true)
    await page.copyButton('pnpm preview')
    expect(page.asks()).toBe(true)
    page.copyHandled('pnpm preview')
    expect(page.asks()).toBe(true)
    page.copyField(FIRST, 0, 5)
    expect(page.asks()).toBe(true)
})

test('T1538 one of two comments copied: the other is still asked about', () => {
    const page = openDocument()
    page.type(FIRST)
    page.type(SECOND)
    page.copyField(FIRST)
    expect(page.asks()).toBe(true)
    page.copyField(SECOND)
    expect(page.asks()).toBe(false)
})

const REPORT = `# Review\n- **Comment: ${FIRST}**\n- **Comment: ${SECOND.split('\n').join('\n    ')}**\n`
const COPIES: Array<[string, (page: ReturnType<typeof openDocument>) => unknown]> = [
    ['a button that writes them', (page) => page.copyButton(REPORT)],
    ['a button that selects them in a field', (page) => page.copyField(REPORT)],
    ['the page\'s own copy handler', (page) => page.copyHandled(REPORT)],
    ['⌘C on the text of the report', (page) => page.copyText(REPORT)],
    ['a button that writes JSON', (page) => page.copyButton(JSON.stringify({ notes: [FIRST, SECOND] }))]
]
for (const [how, copy] of COPIES) {
    test(`T1538 the comments copied are not asked about, more typed after that is: ${how}`, async () => {
        const page = openDocument()
        const field = page.type(FIRST)
        page.type(SECOND)
        await copy(page)
        expect(page.asks()).toBe(false)
        page.type(`${FIRST} And larger.`, field)
        expect(page.asks()).toBe(true)
    })
}

test('T1538 a field that the page drew anew does not keep the question after a copy', async () => {
    const page = openDocument()
    page.type('A first try.').isConnected = false
    page.type(FIRST)
    await page.copyButton(FIRST)
    expect(page.asks()).toBe(false)
})

/** A review kit that shows one screen at a time: going on draws the field anew, with the words it had. */
function openScreens() {
    const page = openDocument()
    const kept: Record<number, string> = {}
    let shown: Field | undefined
    return {
        ...page,
        write(screen: number, words: string): void {
            shown = page.type(words)
            kept[screen] = words
        },
        turn(): void {
            if (shown) shown.isConnected = false
            shown = undefined
        },
        copyReport: () => page.copyButton(Object.values(kept).map((words) => `- Comment: ${words}`).join('\n'))
    }
}

const OTHERS: Array<[string, (page: ReturnType<typeof openDocument>) => unknown]> = [
    ['a word of the text', (page) => page.copyText('Autumn')],
    ['the command button', (page) => page.copyButton('pnpm preview')]
]
for (const [what, copy] of OTHERS) {
    test(`T1538 a comment on a screen that was turned is asked about after a copy of ${what}`, async () => {
        const page = openScreens()
        page.write(1, FIRST)
        page.turn()
        await copy(page)
        expect(page.asks()).toBe(true)
    })
}

test('T1538 a comment on each of three screens: asked about after the command button, not after the report', async () => {
    const page = openScreens()
    for (const [screen, words] of [FIRST, SECOND, 'Fine.'].entries()) {
        page.write(screen, words)
        page.turn()
    }
    await page.copyButton('pnpm preview')
    expect(page.asks()).toBe(true)
    await page.copyReport()
    expect(page.asks()).toBe(false)
})

test('T1538 a comment on a screen that was turned, then the report copied: not asked about', async () => {
    const page = openScreens()
    page.write(1, FIRST)
    page.turn()
    await page.copyReport()
    expect(page.asks()).toBe(false)
})

test('T1538 back on the screen the comment is written over: the report has the new words, and nothing is asked', async () => {
    const page = openScreens()
    page.write(1, FIRST)
    page.turn()
    page.write(1, 'Leave the photo as it is.')
    page.turn()
    await page.copyReport()
    expect(page.asks()).toBe(false)
})

test('T1538 a box that the page empties on «Save» is asked about until its words are copied', async () => {
    const page = openDocument()
    const box = page.type(SECOND)
    box.value = ''
    await page.copyButton('pnpm preview')
    expect(page.asks()).toBe(true)
    await page.copyButton(`- Comment: ${SECOND}`)
    expect(page.asks()).toBe(false)
})

test('T1538 a comment that the person deletes is not asked about', () => {
    const page = openDocument()
    const field = page.type(FIRST)
    page.type('', field)
    expect(page.asks()).toBe(false)
})

test('T1538 words typed in a search box are not a comment', async () => {
    const search = (): Field => ({ nodeType: 1, tagName: 'INPUT', type: 'search', value: '', selectionStart: 0, selectionEnd: 0, isConnected: true })
    const onlySearched = openDocument()
    onlySearched.type('autumn', search())
    expect(onlySearched.asks()).toBe(false)

    const page = openDocument()
    page.type('autumn', search())
    page.type(FIRST)
    expect(page.asks()).toBe(true)
    await page.copyButton(`- Comment: ${FIRST}`)
    expect(page.asks()).toBe(false)
})
