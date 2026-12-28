import { textHookParts, TEXT_HOOK_MAX_CHARACTERS, TEXT_HOOK_SESSION_CHARACTERS, type TextHookView, type TextHookWhen } from '../../../../shared/textHooks'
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

/** What the script passes over: said while the hook is on, not after the fact. */
export function noRoomWords({ tooLong, leftOut, characters, enabled, macs }: Pick<TextHookView, 'tooLong' | 'leftOut' | 'characters' | 'enabled' | 'macs'>): string | null {
    const count = (value: number): string => value.toLocaleString('en-US')
    if (tooLong && (!macs || macs === 'local')) return `Left out: with its heading and files this hook exceeds the ${count(TEXT_HOOK_SESSION_CHARACTERS)} characters that fit in a session.`
    if (tooLong) return `Left out: ${count(characters)} characters with its files now, and ${count(TEXT_HOOK_MAX_CHARACTERS)} fit in one hook.`
    if (!enabled || leftOut === 0) return null
    return `Left out of ${leftOut} open session${leftOut === 1 ? '' : 's'}: with the hooks above it there it is more than the ${count(TEXT_HOOK_SESSION_CHARACTERS)} characters that fit.`
}

/** Hooks a newer app wrote, which this one cannot show. */
export function unreadWords(unread: number): string {
    return `${unread} hook${unread === 1 ? '' : 's'} there cannot be shown by this version.`
}

/** On a bot's screen: hooks that may reach it by something else than its name. */
export function otherTargetsWords(others: number): string {
    return others === 1 ? '1 more hook goes by role, tag or session: see Settings › Hooks.' : `${others} more hooks go by role, tag or session: see Settings › Hooks.`
}

/** The words of a hook on one line, its files by name. */
export function hookTextPieces(text: string): Array<{ text: string; file: boolean }> {
    return textHookParts(text).map((part) => ('file' in part ? { text: `@${part.file.split('/').pop()}`, file: true } : { text: part.text.replace(/\s+/g, ' '), file: false }))
}
