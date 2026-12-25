import { test, expect } from '@playwright/test'
import { parseMarkdown } from '../../src/renderer/src/components/ChatView/markdown/parseMarkdown'

/** T1421 — a code block ends where it ends: an answer that shows Markdown in a longer fence keeps the rest of itself as text. */

const shape = (source: string): Array<{ type: string; value?: string }> =>
    parseMarkdown(source).map((block) => ({ type: block.type, ...('value' in block && typeof block.value === 'string' ? { value: block.value } : {}) }))

test('T1421 a fence of four backticks holds one of three, and closes at its own', () => {
    const blocks = shape('````md\n```js\nx\n```\n````\n\n# After\n\nwords')
    expect(blocks[0]).toEqual({ type: 'code', value: '```js\nx\n```' })
    expect(blocks.filter((block) => block.type === 'code')).toHaveLength(1)
    expect(blocks).toHaveLength(3)
})

test('T1421 a fence of three still closes at three, and one left open runs to the end', () => {
    expect(shape('```js\nx\n```\n\nwords')[0]).toEqual({ type: 'code', value: 'x' })
    expect(shape('```js\nx\n```\n\nwords')).toHaveLength(2)
    expect(shape('```js\nx')).toEqual([{ type: 'code', value: 'x' }])
})
