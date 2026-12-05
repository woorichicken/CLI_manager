import type { ReactNode } from 'react'
import './PreviewMark.css'

/** On hover. The visible word is only «PREVIEW». */
export const PREVIEW_MARK_TITLE = 'Preview — newer and less used; it works, and may still change'

/**
 * A small «PREVIEW» above a name (decision 0022): marks a feature that few people have used yet. It only labels —
 * nothing is switched off. The name keeps its own line, so a row grows by one 9px line and its arrow, shortcut or
 * trailing text stays put. The word is CSS `::before`, so the row's text (search, menus, tests) is still the name.
 */
export function PreviewMark({ children }: { children: ReactNode }) {
    return (
        <span className="preview-mark" data-preview-mark="" title={PREVIEW_MARK_TITLE}>
            {children}
        </span>
    )
}
