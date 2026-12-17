import type { Checklist, ChecklistItem } from '../../../shared/types'
import { itemState } from '../../../shared/bots'

const INDENT = '   '

function box(item: ChecklistItem): string {
    const state = itemState(item)
    return state === 'done' ? '[x]' : state === 'canceled' ? '[canceled]' : '[ ]'
}

/** Who does it and its state, then what it waits on, the open question, the answer — one line each. */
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
        lines.push(`Question to the user: ${item.ask.text.replace(/\s+/g, ' ').trim()}`)
        if (item.ask.replies.length > 0) lines.push(`Quick replies: ${item.ask.replies.join(' | ')}`)
    } else if (item.answer) {
        lines.push(`User answered: ${item.answer.text.replace(/\s+/g, ' ').trim()}`)
    }
    if (item.doneMeans) lines.push(`Done means: ${item.doneMeans.replace(/\s+/g, ' ').trim()}`)
    return lines.map((line) => INDENT + line)
}

/**
 * A checklist as text to paste to an agent (ffbfb55e): what is on it, what is done or canceled, who
 * does what and what waits on the user, and how the agent checks an item off. By id — the title may
 * not be unique, and the chip then shows the agent's progress.
 */
export function checklistForAgent(checklist: Checklist, projectName?: string, sessionNames?: Map<string, string>): string {
    const about = [projectName ? `Project: ${projectName}` : null, checklist.due ? `Due: ${checklist.due}` : null].filter(Boolean).join(' · ')
    const items = checklist.items.flatMap((item, index) => [`${index + 1}. ${box(item)} ${item.text}`, ...workLines(item, sessionNames)])
    return [
        `Checklist "${checklist.title}" (id ${checklist.id})`,
        ...(about ? [about] : []),
        '',
        ...items,
        '',
        `Work through the open items ([ ]); [canceled] ones are closed. When one is done, check it off with the CLI Manager MCP tool checklist_check (checklist: "${checklist.id}", item: its number). If an item needs the user's decision, ask with checklist_ask.`
    ].join('\n')
}
