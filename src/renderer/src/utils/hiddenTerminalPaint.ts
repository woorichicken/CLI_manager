import type { Terminal } from '@xterm/xterm'

interface RowRenderer {
    renderRows(start: number, end: number): void
}

/**
 * xterm 6.0's DOM renderer paints all rows on a selection refresh, including on every
 * scroll, even when its IntersectionObserver has paused ordinary rendering. Only defer
 * drawing rows. Parsing, the viewport, selections, size and history keep running.
 * This is a private xterm seam, so leave an unfamiliar renderer alone (T623).
 */
export function deferHiddenRows(term: Terminal): (() => void) | undefined {
    if (!term.element?.querySelector('.xterm-rows')) return
    const core = (term as unknown as {
        _core?: { _renderService?: { _renderer?: { value?: RowRenderer } } }
    })._core
    const renderer = core?._renderService?._renderer?.value
    if (typeof renderer?.renderRows !== 'function' || !Object.isExtensible(renderer)) return

    const paint = renderer.renderRows
    let dirty = false
    const defer = () => { dirty = true }
    if (!Reflect.set(renderer, 'renderRows', defer)) return
    return () => {
        if (renderer.renderRows !== defer) return
        renderer.renderRows = paint
        if (dirty) term.refresh(0, term.rows - 1)
    }
}
