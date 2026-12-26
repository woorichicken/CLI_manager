import { textHookParts, type TextHookView, type TextHookWhen } from '../../../../shared/textHooks'
import { formatAgo } from '../../utils/board'

export const WHEN_LABELS: Record<TextHookWhen, string> = { start: 'A session starts', compact: 'After compaction' }

export function whenWords(when: readonly TextHookWhen[]): string {
    return when.map((one) => WHEN_LABELS[one]).join(' · ')
}

/** `cli 팀장 changed it · 2m`: said for what an agent did, and for what was removed. */
export function changeWords({ change }: Pick<TextHookView, 'change'>, now = Date.now()): string | null {
    if (change.via === 'app' && change.what !== 'removed') return null
    const verb = { added: 'Added', changed: 'Changed', removed: 'Removed', undone: 'Change taken back' }[change.what]
    const ago = formatAgo(change.at, now)
    return `${verb}${change.via === 'api' ? ` by API · ${change.by ?? 'unknown'}` : ''} · ${ago === 'now' ? 'just now' : `${ago} ago`}`
}

export function addedWords({ added, sessions }: Pick<TextHookView, 'added' | 'sessions'>, now = Date.now()): string {
    const open = `for ${sessions} open session${sessions === 1 ? '' : 's'}`
    if (!added.last) return `Not added yet · ${open}`
    const ago = formatAgo(added.last.at, now)
    const where = added.last.session ? ` in ${added.last.session}` : ''
    return `Added ${added.week}× this week · last ${ago === 'now' ? 'just now' : `${ago} ago`}${where} · ${open}`
}

/** The words of a hook on one line, its files by name. */
export function hookTextPieces(text: string): Array<{ text: string; file: boolean }> {
    return textHookParts(text).map((part) => ('file' in part ? { text: `@${part.file.split('/').pop()}`, file: true } : { text: part.text.replace(/\s+/g, ' '), file: false }))
}
