import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { checklistKey, type CurrentChecklist, type HeaderChecklist } from '../../hooks/useChecklists'
import { otherLayerOpen } from '../../utils/pageEscapeLayers'
import { hasPrimaryModifier } from '../../utils/platform'
import { workWords } from '../../utils/workSearch'

const FIND_FROM_LISTS = 9

/** Leaving one ends what is written there, unless it says that it keeps it. */
const WRITING = ':is(input:not([type="checkbox"]), textarea, [contenteditable="true"]):not([data-keeps-words])'

const plain = (text: string): string => text.normalize('NFC').toLowerCase()

/** Null: not found. `item`: the text that has the words which the title and the tags do not. */
export function findInChecklist({ title, tags = [], items }: Pick<HeaderChecklist, 'title' | 'tags' | 'items'>, words: readonly string[]): { item?: string } | null {
    const head = plain([title, ...tags.map((tag) => `#${tag}`)].join('\n'))
    const left = words.filter((word) => !head.includes(word))
    if (left.length === 0) return {}
    const item = items.find(({ text }) => left.every((word) => plain(text).includes(word)))
    return item ? { item: item.text } : null
}

/** Narrows what the list shows, together with its Mac and tag. The checklist that is open stays open. */
export function useChecklistFind(nav: CurrentChecklist, page: RefObject<HTMLElement | null>) {
    const field = useRef<HTMLInputElement>(null)
    const { checklists, current, select, query, setQuery } = nav
    const words = useMemo(() => workWords(query), [query])
    const found = useMemo(() => new Map(checklists.flatMap((list) => {
        const hit = findInChecklist(list, words)
        return hit ? [[checklistKey(list), hit.item] as const] : []
    })), [checklists, words])
    const shown = useMemo(() => checklists.filter((list) => found.has(checklistKey(list))), [checklists, found])
    const step = (delta: 1 | -1): void => {
        if (shown.length === 0) return
        const at = shown.findIndex((list) => current && checklistKey(list) === checklistKey(current))
        const from = at < 0 && delta < 0 ? 0 : at
        select(checklistKey(shown[(from + delta + shown.length) % shown.length]))
    }

    useEffect(() => {
        // capture: the panel keeps its keys from the window
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.defaultPrevented || event.isComposing || !hasPrimaryModifier(event) || event.shiftKey || event.altKey || event.code !== 'KeyF') return
            const target = event.target as Node | null
            if (!page.current || !field.current || (target && target !== document.body && !page.current.contains(target)) || otherLayerOpen(page.current)) return
            if (target !== field.current && target instanceof Element && target.matches(WRITING)) return
            event.preventDefault()
            event.stopPropagation()
            field.current.focus()
            field.current.select()
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
    }, [page])

    return {
        field,
        query,
        setQuery,
        words,
        offered: nav.all.length >= FIND_FROM_LISTS || query !== '',
        /** The item text to show for a checklist that was found by it. */
        itemOf: (key: string): string | undefined => found.get(key),
        nav: words.length > 0 ? { ...nav, checklists: shown, page: step } : nav
    }
}

export type ChecklistFind = ReturnType<typeof useChecklistFind>
