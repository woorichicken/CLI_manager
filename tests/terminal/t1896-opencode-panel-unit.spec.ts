import { expect, test } from '@playwright/test'
import { Terminal } from '@xterm/headless'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readOpencodePanel } from '../../src/main/opencodePanel'
import { openCodeKeys } from '../../src/main/opencodePrompt'

async function panel(name: string, session = 'session', colours = true, redraw = '') {
    const file = name.startsWith('opencode-') ? name : '2.5.1/panels/' + name
    const data = readFileSync(join(__dirname, 'fixtures/opencode', file + '.ansi'), 'utf8')
    const term = new Terminal({ allowProposedApi: true, cols: name.startsWith('pane160') ? 160 : 110, rows: 36 })
    try {
        const ansi = colours ? data : data.replace(/\x1b\[[\d;]*m/g, '')
        await new Promise<void>(done => term.write(ansi + redraw, done))
        return readOpencodePanel(term.buffer.active, session)
    } finally {
        term.dispose()
    }
}

test('T1896 arrows change the highlighted row and invalidate a stale click', async () => {
    const first = (await panel('single'))!.menu
    const second = (await panel('second'))!.menu
    expect(first.question).toBe('Which sample colour?')
    expect(first.options.map(o => [o.number, o.label, o.description, o.selected])).toEqual([
        [1, 'Blue', 'Ocean', true], [2, 'Red', 'Fire', false], [3, 'Type your own answer', undefined, false]
    ])
    expect(second.options.map(o => o.selected)).toEqual([false, true, false])
    expect(second.dialog).toBe(first.dialog)
    expect(second.signature).not.toBe(first.signature)
    expect((await panel('single', 'another'))!.menu.signature).not.toBe(first.signature)
    const keys = openCodeKeys(first, { signature: first.signature, optionIndex: 1 })
    expect(keys.map(key => key.data)).toEqual(['2'])
    expect(keys[0].ready({ menu: second })).toBe(false)
    expect(await panel('answered')).toBeNull()
})

test('T1896 selecting a custom answer, opening the editor, typing and closing it', async () => {
    const own = (await panel('own'))!.menu
    expect(own.options.at(-1)).toMatchObject({ selected: true, custom: true })
    const editor = (await panel('editor'))!
    const typed = (await panel('typed'))!
    expect(editor.escape).toBe('close')
    expect(editor.editing).toBe('')
    expect(typed.editing).toBe('Triangle')
    expect(typed.menu.answerable).toBe(false)
    expect(typed.menu.dialog).toBe(own.dialog)
    expect(typed.menu.signature).not.toBe(editor.menu.signature)
    const keys = openCodeKeys(own, { signature: own.signature, customText: 'Triangle' })
    expect(keys.map(key => key.data)).toEqual(['3', 'Triangle', '\r'])
    expect(keys[1].ready(editor)).toBe(true)
    expect(keys[2].ready(editor)).toBe(false)
    expect(keys[2].ready(typed)).toBe(true)
    expect((await panel('close'))?.menu.answerable).toBe(false)
})

test('T1896 the focus can move independently of ticks', async () => {
    const one = (await panel('one'))!.menu
    const next = (await panel('next'))!.menu
    const both = (await panel('both'))!.menu
    expect(one.multi).toBe(true)
    expect(one.options.map(o => o.checked)).toEqual([true, false, false])
    expect(next.options.map(o => o.checked)).toEqual([true, false, false])
    expect(next.options.map(o => o.selected)).toEqual([false, true, false])
    expect(both.options.map(o => o.checked)).toEqual([true, true, false])
    expect(both.signature).not.toBe(next.signature)
    expect(both.dialog).toBe(one.dialog)
    const [first] = openCodeKeys(one, { signature: one.signature, optionIndices: [0, 1] })
    expect(first.ready({ menu: next })).toBe(false)
})

test('T1896 moving to the next question, reviewing and dismissing', async () => {
    const tabs = (await panel('tabs'))!
    expect(tabs.escape).toBe('dismiss')
    const colour = tabs.menu
    const shape = (await panel('shape'))!.menu
    expect(colour.steps?.map(step => step.label)).toEqual(['Colour', 'Shape', 'Submit'])
    expect(shape.question).toBe('Which sample shape?')
    expect(shape.dialog).not.toBe(colour.dialog)
    expect((await panel('review'))!.menu).toMatchObject({ kind: 'review', context: ['Colour: Blue', 'Shape: Square'] })
    expect(await panel('dismissed')).toBeNull()
})

test('T1896 a permission requires a legible command and an unambiguous highlight', async () => {
    const permission = (await panel('permission'))!.menu
    const reject = (await panel('reject'))!.menu
    expect(permission).toMatchObject({ kind: 'permission', answerable: true, context: ['$ printf rejected-sample'] })
    expect(permission.options.find(o => o.selected)?.label).toBe('Allow once')
    expect(reject.options.find(o => o.selected)?.label).toBe('Reject')
    expect(reject.signature).not.toBe(permission.signature)
    expect((await panel('permission', 'session', false))?.menu.answerable).toBe(false)
    expect((await panel('single', 'session', false))?.menu.answerable).toBe(false)
})

test('T1896 the sidebar path beside the bottom border is outside the question', async () => {
    const wide = (await panel('pane160'))!
    expect(wide?.menu.question).toBe('Which sample colour?')
    expect(wide.customColumns).toBe(105)
    expect((await panel('pane160', 'session', false))?.menu.answerable).toBe(false)
    expect(wide.menu.signature).toBe((await panel('single'))!.menu.signature)
})

test('T1896 past versions and an answered conversation', async () => {
    expect((await panel('opencode-1.18.15-question'))?.menu.answerable).toBe(false)
    expect((await panel('opencode-2.4.3-question'))?.menu.question).toBe('Which colour do you prefer?')
    expect(await panel('opencode-2.4.3-answered')).toBeNull()
    expect(await panel('opencode-2.4.3-working')).toBeNull()
})

test('T1896 an interrupt hint inside a live question is part of its text', async () => {
    const frame = await panel('pane160-busy')
    expect(frame?.menu).toMatchObject({ question: 'What does esc to interrupt do?', answerable: true })
    expect(frame?.menu.signature).not.toBe((await panel('pane160'))!.menu.signature)
})

test('T1896 ambiguous highlights and unreadable layouts offer only the terminal', async () => {
    const duplicate = await panel('single', 'session', true, '\x1b[30;6H\x1b[38;2;118;153;254m2')
    expect(duplicate?.menu).toMatchObject({ answerable: false, options: [] })
    const tabs = await panel('tabs', 'session', true, '\x1b[24;14H\x1b[1mShape')
    expect(tabs?.menu.answerable).toBe(false)
    const missing = await panel('single', 'session', true, '\x1b[30;6H9')
    expect(missing?.menu.answerable).toBe(false)
    const history = await panel('single', 'session', true, '\x1b[36;1HNew turn')
    expect(history).toBeNull()
})
