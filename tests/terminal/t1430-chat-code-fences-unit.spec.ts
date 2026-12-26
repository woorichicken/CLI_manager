import { test, expect } from '@playwright/test'
import { parseMarkdown, type InlineNode, type MarkdownBlock } from '../../src/renderer/src/components/ChatView/markdown/parseMarkdown'

/**
 * T1430 (unit) — Code in an answer is drawn as the agent wrote it, and what follows it stays an answer: a fence longer
 * than three backticks closes at its own length, a fence under a nested or a two-digit list item is code, so is one an
 * item begins with, and a line that opens and closes its backticks is a line of text.
 */

const words = (nodes: InlineNode[]): string =>
    nodes.map((node) => ('value' in node ? node.value : 'children' in node ? words(node.children) : words(node.fallback))).join('')
const codes = (blocks: MarkdownBlock[]): Array<{ language: string; value: string }> =>
    blocks.flatMap((block) => {
        if (block.type === 'code') return [{ language: block.language, value: block.value }]
        if (block.type === 'list') return block.items.flatMap((item) => codes(item.blocks ?? []))
        return block.type === 'blockquote' ? codes(block.blocks) : []
    })
const paragraphs = (blocks: MarkdownBlock[]): string[] =>
    blocks.flatMap((block) => (block.type === 'paragraph' ? [block.lines.map(words).join('\n')] : []))

test('a fence of four backticks ends at four, and the answer goes on after it', () => {
    const blocks = parseMarkdown(['````', 'one', '````', '', 'After it.'].join('\n'))
    expect(codes(blocks)).toEqual([{ language: '', value: 'one' }])
    expect(paragraphs(blocks)).toEqual(['After it.'])
})

test('a fence inside a longer one is part of its code', () => {
    const inner = ['# Title', '```js', 'let a', '```', 'end']
    const blocks = parseMarkdown(['````markdown', ...inner, '````', '', 'After it.'].join('\n'))
    expect(codes(blocks)).toEqual([{ language: 'markdown', value: inner.join('\n') }])
    expect(paragraphs(blocks)).toEqual(['After it.'])
})

for (const [name, lines] of [
    ['a two-digit item', ['10. Clean up', '    ```bash', '    rm -f build/*.log dist/*.tmp', '    ```', '11. Done']],
    ['a nested item', ['- One', '  - Two', '    ```bash', '    rm -f build/*.log dist/*.tmp', '    ```', '  - Three']]
] as const) {
    test(`a fence under ${name} is code, letter for letter`, () => {
        expect(codes(parseMarkdown(lines.join('\n')))).toEqual([{ language: 'bash', value: 'rm -f build/*.log dist/*.tmp' }])
    })
}

for (const [name, lines] of [
    ['a nested item', ['- One', '  - ```bash', '    ls *.log *.tmp', '    ```', '  - Three']],
    ['a first-level item', ['1. ```bash', '   ls *.log *.tmp', '   ```', '2. Two']]
] as const) {
    test(`a fence that ${name} begins with is code, and the answer goes on after it`, () => {
        const blocks = parseMarkdown([...lines, '', 'After it.'].join('\n'))
        expect(codes(blocks)).toEqual([{ language: 'bash', value: 'ls *.log *.tmp' }])
        expect(paragraphs(blocks)).toEqual(['After it.'])
    })
}

test('a fence an item begins with and never closes ends with the item', () => {
    const writing = '- One\n- ```bash\n  ls *.log *.tmp'
    expect(codes(parseMarkdown(writing))).toEqual([{ language: 'bash', value: 'ls *.log *.tmp' }])
    const blocks = parseMarkdown(`${writing}\n- Three\n\nAfter it.`)
    expect(codes(blocks)).toEqual([{ language: 'bash', value: 'ls *.log *.tmp' }])
    expect(paragraphs(blocks)).toEqual(['After it.'])
})

test('an item about three backticks keeps its words, and the block after it is drawn', () => {
    const about = parseMarkdown('- Two\n- ``` opens a block\n\n```\nls\n```')
    expect(codes(about)).toEqual([{ language: '', value: 'ls' }])
    expect(about.flatMap((block) => (block.type === 'list' ? block.items.map((item) => words(item.content)) : []))).toEqual(['Two', '``` opens a block'])
})

test('three backticks closed on their own line open no block', () => {
    const blocks = parseMarkdown('```npm test``` first.\n\nThen the build.')
    expect(codes(blocks)).toEqual([])
    expect(paragraphs(blocks).join('\n')).toContain('npm test')
    expect(paragraphs(blocks)).toContain('Then the build.')
})

test('a plain fence, one under a one-digit item and one that never closes are drawn as before', () => {
    expect(codes(parseMarkdown('```ts\nlet a\n```\n\nAfter.'))).toEqual([{ language: 'ts', value: 'let a' }])
    expect(codes(parseMarkdown('1. One\n   ```ts\n   let a\n   ```\n2. Two'))).toEqual([{ language: 'ts', value: 'let a' }])
    expect(codes(parseMarkdown('```ts\nstill being written'))).toEqual([{ language: 'ts', value: 'still being written' }])
})
