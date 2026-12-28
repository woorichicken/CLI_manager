import { createHash } from 'node:crypto'
import type { PromptAnswer, PromptMenu, PromptOption } from '../shared/conversation'
import { KEYS, PromptAnswerError } from './promptScreen'

type Style = { bg: string; bold: boolean; backgroundColumns?: number }
type ReadStyle = (row: number, offset: number) => Style | undefined
type PanelRow = { text: string; raw: string; row: number }
export type OpenCodeFrame = { menu: PromptMenu; editing?: string; customColumns?: number }
export const OPENCODE_TERMINAL_ANSWER = 'Answer this question in the terminal.'
const unreadable = /[…\u202a-\u202e\u2066-\u2069]/
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const permissionTitle = '△ Permission required'
const alwaysText = 'This will always allow the following patterns for this project.'
const choices = ['Allow once', 'Always allow', 'Reject']
const custom = 'Type your own answer'
const right = '\x1b[C'
const left = '\x1b[D'

export function readOpencodePrompt(rows: string[], style: ReadStyle, session: string): OpenCodeFrame | null {
    const bottom = rows.findLastIndex(line => line.trim() !== '')
    if (rows[bottom]?.trim() !== '┃') return null
    const panel: PanelRow[] = []
    for (let row = bottom - 1; row >= 0; row--) {
        const raw = rows[row]
        const line = /^\s*┃(?:  (.*))?$/.exec(raw.trimEnd())
        if (!line) return null
        const text = line[1]?.trim() ?? ''
        if (!text) continue
        if (text === permissionTitle || text === 'Questions') {
            if (rows[row - 1]?.trim() !== '┃') return null
            const prior = rows.slice(0, row - 1).findLast(value => !/^\s*┃?\s*$/.test(value) && value.trim() !== 'Press ctrl+b to move running work to the background')?.trim() ?? ''
            if (text === permissionTitle) return permission(panel, style, session, prior)
            if (panel.some(line => unreadable.test(line.text))) return null
            if (!/^→ Asked \d+ questions?$/.test(prior)) return null
            return question(panel, style, session)
        }
        panel.unshift({ text, raw, row })
    }
    return null
}

function permission(panel: PanelRow[], style: ReadStyle, session: string, prior: string): OpenCodeFrame | null {
    const terminal = (): OpenCodeFrame => {
        const dialog = digest([session, 'permission', 'terminal', panel.map(line => line.text)])
        return { menu: { agent: 'opencode', kind: 'permission', question: OPENCODE_TERMINAL_ANSWER, context: [],
            options: [], multi: false, answerable: false, dialog, signature: dialog } }
    }
    if (panel.map(line => line.text).join(' ').startsWith(alwaysText)) return terminal()
    const action = panel.findIndex(line => line.text.startsWith('Allow once '))
    if (action < 0 || !/^Allow once\s+Always allow\s+Reject\s+ctrl\+f fullscreen\s+⇆ select\s+enter confirm$/.test(panel.slice(action).map(line => line.text).join(' '))) return null
    const { raw, row } = panel[action]
    const backgrounds = choices.map(label => style(row, raw.indexOf(label))?.bg)
    if (backgrounds.includes(undefined) || new Set(backgrounds).size !== 2) return null
    const selected = backgrounds.findIndex(value => backgrounds.indexOf(value) === backgrounds.lastIndexOf(value))
    if (selected === 1) return terminal()
    const command = /^┃\s+[\u2800-\u28ff] (.+)$/.exec(prior)?.[1]
    if (!command || unreadable.test(command) || action !== 1 || panel[0].text !== '$ ' + command) return null
    const context = [panel[0].text]
    const dialog = digest([session, 'permission', context])
    const options = [0, 2].map(index => ({ index, label: choices[index], number: null, selected: selected === index }))
    return { menu: { agent: 'opencode', kind: 'permission', question: 'Permission required', context, options, multi: false,
        answerable: true, dialog, signature: digest([dialog, selected]) } }
}

function question(panel: PanelRow[], style: ReadStyle, session: string): OpenCodeFrame | null {
    const footer = panel.pop()?.text.replace(/\s+/g, ' ')
    const review = footer === '⇆ tab enter submit esc dismiss'
    const editing = footer === 'enter submit esc close'
    const multi = footer === '⇆ tab ↑↓ select enter toggle esc dismiss'
    const tabbed = multi || review || footer === '⇆ tab ↑↓ select enter confirm esc dismiss'
    if (!tabbed && !editing && footer !== '↑↓ select enter submit esc dismiss') return null
    const bar = panel[0]
    const tabs = bar?.text.endsWith('  Submit') ? bar.text.split(/\s{2,}/) : []
    if (tabbed !== (tabs.length > 0) && !editing) return null
    if (tabs.length) panel.shift()
    const active = tabs.filter(label => style(bar.row, bar.raw.indexOf(label))?.bold)
    const current = tabs.indexOf(active[0])
    if (tabs.length && (new Set(tabs).size !== tabs.length || active.length !== 1 || review !== (current === tabs.length - 1))) return null
    if (review) {
        const context = panel.map(line => line.text)
        if (context.length !== tabs.length - 1 || !context.every((value, i) => value.startsWith(tabs[i] + ': '))) return null
        const dialog = digest([session, 'review', context])
        return { menu: { agent: 'opencode', kind: 'review', question: 'Review your answers', context, multi: false,
            options: [{ index: 0, number: null, label: 'Submit', selected: true }], answerable: true, dialog, signature: dialog } }
    }
    const title = panel.shift()?.text
    if (!title) return null
    const options: PromptOption[] = []
    let draft: string | undefined
    let customColumns: number | undefined
    for (const [position, line] of panel.entries()) {
        const match = /^([1-9])\. (?:\[([ ✓])\] )?(.+)$/.exec(line.text)
        if (!match) {
            const last = options.at(-1)
            if (!last || last.custom || !/^\s*┃ {5,}\S/.test(line.raw)) return null
            last.description = [last.description, line.text].filter(Boolean).join(' ')
            continue
        }
        if (Number(match[1]) !== options.length + 1 || (match[2] !== undefined) !== multi) return null
        const own = position === panel.length - 1
        if (own && !multi) {
            // OpenCode 2.5.1 leaves three cells after the editor inside the panel (67 usable in 80 columns).
            const start = line.raw.indexOf(match[3], line.raw.indexOf(match[1] + '. ') + 3)
            customColumns = Math.max(0, (style(line.row, start)?.backgroundColumns ?? 0) - 3)
        }
        if (own && editing) draft = match[3] === custom ? '' : match[3]
        if (own && !editing && match[3] !== custom) return null
        options.push({ index: options.length, number: Number(match[1]), label: own ? custom : match[3], selected: false,
            ...(own ? { custom: true } : {}), ...(multi ? { checked: match[2] === '✓' } : {}) })
    }
    if (options.length < 2 || !options.at(-1)?.custom) return null
    const dialog = digest([session, title, tabs, current, options.map(option => [option.label, option.description])])
    const signature = digest([dialog, options.map(option => option.checked), draft])
    const steps = tabs.map((label, index) => ({ label, answered: index < current, ...(label === 'Submit' ? { submit: true as const } : {}) }))
    const menu: PromptMenu = { agent: 'opencode', kind: 'question', question: title, context: [], options, multi, dialog, signature,
        answerable: !editing, ...(steps.length ? { steps } : {}),
        ...(multi ? { submitRow: { label: 'Review', selected: false, after: options.length - 1 } } : {}) }
    return { menu, editing: draft, customColumns }
}

export interface OpenCodeKey {
    data: string
    requiredColumns?: number
    ready: (frame: OpenCodeFrame) => boolean
}

// OpenCode 2.5.1 accepts an option number directly. A permission uses horizontal arrows and Enter.
export function openCodeKeys(menu: PromptMenu, answer: PromptAnswer): OpenCodeKey[] {
    const invalid = (): never => { throw new PromptAnswerError('Choose an answer shown on this card.') }
    const same = (frame: OpenCodeFrame) => frame.menu.signature === menu.signature
    if (!menu.answerable) throw new PromptAnswerError(OPENCODE_TERMINAL_ANSWER)
    if (menu.kind === 'permission') {
        if (!('optionIndex' in answer) || answer.signature !== menu.signature) return invalid()
        const target = answer.optionIndex
        if (target !== 0 && target !== 2) return invalid()
        const at = menu.options.find(option => option.selected)?.index
        if (at !== 0 && at !== 2) return invalid()
        if (at === target) return [{ data: KEYS.enter, ready: same }]
        return [
            { data: at === 0 ? left : right, ready: same },
            { data: KEYS.enter, ready: frame => frame.menu.answerable && frame.menu.dialog === menu.dialog &&
                frame.menu.options.some(option => option.index === target && option.selected) }
        ]
    }
    if (menu.multi) {
        if (!('optionIndices' in answer) || !Array.isArray(answer.optionIndices) || answer.customText) return invalid()
        const wanted = new Set(answer.optionIndices)
        if (!wanted.size || answer.optionIndices.some(i => !Number.isInteger(i) || !menu.options[i] || menu.options[i].custom)) return invalid()
        const keys: OpenCodeKey[] = []
        const ticks = menu.options.map(option => option.checked)
        const next = (data: string) => {
            const expected = ticks.slice()
            keys.push({ data, ready: keys.length === 0 ? same : frame => frame.menu.dialog === menu.dialog && frame.menu.multi && frame.menu.options.every((o, i) => o.checked === expected[i]) })
        }
        for (const option of menu.options) {
            if (ticks[option.index] === wanted.has(option.index)) continue
            if (option.custom) return invalid()
            next(String(option.number))
            ticks[option.index] = !ticks[option.index]
        }
        next(KEYS.tab)
        return keys
    }
    if ('customText' in answer) {
        const option = menu.options.find(o => o.custom)
        const text = typeof answer.customText === 'string' ? answer.customText.trim() : ''
        if (typeof answer.customText === 'string' && (unreadable.test(text) || /[\r\n\u0085\u2028\u2029]/.test(answer.customText))) {
            throw new PromptAnswerError(OPENCODE_TERMINAL_ANSWER)
        }
        if (!option || !text || text === custom || /[\x00-\x1f\x7f-\x9f]/.test(text)) return invalid()
        const editor = (value: string) => (frame: OpenCodeFrame) => frame.menu.dialog === menu.dialog && frame.editing === value
        // Reserve two cells for Hangul and other potentially wide glyphs. A wrapped editor cannot be verified.
        let requiredColumns = 0
        for (const char of text) requiredColumns += char.codePointAt(0)! <= 0xff ? 1 : 2
        return [{ data: String(option.number), requiredColumns, ready: same }, { data: text, requiredColumns, ready: editor('') }, { data: KEYS.enter, ready: editor(text) }]
    }
    if (!('optionIndex' in answer) || !Number.isInteger(answer.optionIndex)) return invalid()
    const choice = menu.options[answer.optionIndex]
    if (!choice || choice.custom) return invalid()
    if (menu.kind === 'question') return [{ data: String(choice.number), ready: same }]
    if (menu.kind === 'review' && choice.selected) return [{ data: KEYS.enter, ready: same }]
    return invalid()
}
