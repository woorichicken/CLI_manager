import type { Checklist, ChecklistItem } from '../../../shared/types'
import { itemState } from '../../../shared/bots'

const INDENT = '   '
// Control characters (C0, DEL, C1 — NEL U+0085 among them) and the Unicode line and paragraph
// separators, which some readers break lines on.
const LINE_BREAKERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g

/**
 * Any text that goes into the copy, as one line. The copy is read by an agent line by line: a
 * name or an answer with a line break in it could otherwise write a fake item line.
 */
export function oneLineForAgent(value: string): string {
    return value.replace(LINE_BREAKERS, ' ').replace(/\s+/g, ' ').trim()
}

function box(item: ChecklistItem): string {
    const state = itemState(item)
    return state === 'done' ? '[x]' : state === 'canceled' ? '[canceled]' : '[ ]'
}

/** `shown`: the items in the order they are on screen, when that is another one. */
export function checklistText(checklist: Checklist, selected?: ReadonlySet<string>, shown: readonly ChecklistItem[] = checklist.items): string {
    return [
        ...(selected ? [] : [checklist.title]),
        ...shown.filter(item => !selected || selected.has(item.id)).map(item => `${box(item)} ${item.text}`)
    ].join('\n')
}

/** Who does it and its state, then what it waits on, the question and its answer, what done means — one line each. */
function workLines(item: ChecklistItem, sessionNames?: Map<string, string>): string[] {
    const state = itemState(item)
    const lines: string[] = []
    const who = !item.assignee
        ? null
        : item.assignee.kind === 'bot'
          ? `bot ${item.assignee.name}`
          : `session ${sessionNames?.get(item.assignee.id) ?? '(closed)'} (id ${item.assignee.id})`
    const status = state === 'planned' || state === 'done' || state === 'canceled' ? null : state
    if (who || status) lines.push([who && `Assignee: ${who}`, status && `Status: ${status}`].filter(Boolean).join(' · '))
    if (state === 'waiting' && item.wait) lines.push(`Waiting on: ${item.wait}`)
    if (state === 'needs_you' && item.ask) {
        lines.push(`Question to the user: ${item.ask.text}`)
        if (item.ask.replies.length > 0) lines.push(`Quick replies: ${item.ask.replies.map(oneLineForAgent).join(' | ')}`)
    } else if (item.answer) {
        if (item.ask) lines.push(`Asked the user: ${item.ask.text}`)
        lines.push(item.answer.recordedInSession
            ? 'Marked answered in session. No answer was sent from this checklist.'
            : `User answered: ${item.answer.text}`)
    }
    if (item.due) lines.push(`Due: ${item.due}`)
    if (item.doneMeans) lines.push(`Done means: ${item.doneMeans}`)
    return lines.map((line) => INDENT + oneLineForAgent(line))
}

/**
 * A checklist as text to paste to an agent (ffbfb55e): what is on it, what is done or canceled, who
 * does what and what waits on the user, and how the agent checks an item off. By id — the title may
 * not be unique, and the chip then shows the agent's progress.
 */
export function checklistForAgent(checklist: Checklist, projectName?: string, sessionNames?: Map<string, string>, selected?: ReadonlySet<string>, shown: readonly ChecklistItem[] = checklist.items): string {
    const about = [projectName ? `Project: ${projectName}` : null, checklist.due ? `Due: ${checklist.due}` : null].filter(Boolean).join(' · ')
    const items = shown.flatMap((item) => selected && !selected.has(item.id) ? [] : [
        oneLineForAgent(`${checklist.items.indexOf(item) + 1}. ${box(item)} ${item.text}`),
        ...workLines(item, sessionNames)
    ])
    return [
        oneLineForAgent(`Checklist "${checklist.title}" (id ${checklist.id})`),
        ...(about ? [oneLineForAgent(about)] : []),
        '',
        ...items,
        '',
        `Work through the open items ([ ]); [canceled] ones are closed. When one is done, check it off with the CLI Manager MCP tool checklist_check (checklist: "${oneLineForAgent(checklist.id)}", item: its number). If an item needs the user's decision, ask with checklist_ask.`
    ].join('\n')
}
