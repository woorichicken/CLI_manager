import { test, expect } from '@playwright/test'
import { parseMarkdown, type InlineNode } from '../../src/renderer/src/components/ChatView/markdown/parseMarkdown'

/**
 * T1431 (unit) — An answer's own characters stay in it: a `*` with a space on its inner side is a star someone wrote.
 */

const words = (nodes: InlineNode[]): string =>
    nodes.map((node) => ('value' in node ? node.value : 'children' in node ? words(node.children) : words(node.fallback))).join('')
const line = (text: string): InlineNode[] => {
    const [block] = parseMarkdown(text)
    if (block?.type !== 'paragraph') throw new Error(`not a paragraph: ${block?.type}`)
    return block.lines[0]
}

for (const text of ['The size is 3 * 4 * 5 here', 'Only *.log and *.tmp go', 'a * b * c']) {
    test(`nothing is taken out of «${text}»`, () => {
        expect(words(line(text))).toBe(text)
    })
}

test('italics are still italics', () => {
    expect(line('an *important* word')).toContainEqual({ type: 'em', children: [{ type: 'text', value: 'important' }] })
    expect(words(line('**bold** and *thin*'))).toBe('bold and thin')
})

test('bold with a space before its closing stars is still bold', () => {
    expect(line('**Note: **words')).toEqual([{ type: 'strong', children: [{ type: 'text', value: 'Note: ' }] }, { type: 'text', value: 'words' }])
    expect(line('**항목: **설명')).toEqual([{ type: 'strong', children: [{ type: 'text', value: '항목: ' }] }, { type: 'text', value: '설명' }])
})
