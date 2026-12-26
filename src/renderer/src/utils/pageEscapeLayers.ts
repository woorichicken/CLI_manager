/**
 * Layers of the app outside a page tab (Board · Map) that take Esc themselves — a popover, a panel, a menu, a dialog.
 * With one open and the focus on the body, Esc is theirs: the page must neither go back nor close its session panel
 * (④ · #262 review 4). Read before any handler runs — the popover this same Esc closes is gone by the page's turn.
 * One kept in a page tab that is behind does not count: it is not on screen.
 */
import { onScreen } from './sessionInputFocus'

// [data-sidebar-menu]: the sidebar's and a pill's / card's session menu (PageSessionMenu) — it has no role (#278 review 1)
const OTHER_ESCAPE_LAYERS = '[aria-modal="true"], [role="dialog"], [role="menu"], [data-sidebar-menu], [data-file-preview], [data-testid="inbox-popover"], [data-testid="checklist-panel"], .fixed.inset-0'

export function otherLayerOpen(page: HTMLElement): boolean {
    return Array.from(document.querySelectorAll<HTMLElement>(OTHER_ESCAPE_LAYERS)).some(layer => !page.contains(layer) && !layer.contains(page) && onScreen(layer))
}
