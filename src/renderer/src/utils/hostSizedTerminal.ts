export interface GridSize {
    cols: number
    rows: number
}

const MIN_FONT_SIZE = 6
const FONT_STEP = 0.5

/**
 * The font that shows a grid of `host` cells in a box holding `box` cells at `currentFont` — never larger than the
 * person's own size: a grid smaller than the box leaves room beside it instead.
 */
export function fontToFitHostSize(host: GridSize, box: GridSize, currentFont: number, personFont: number): number {
    const fits = currentFont * Math.min(box.cols / host.cols, box.rows / host.rows)
    if (fits >= personFont) return personFont
    return Math.max(MIN_FONT_SIZE, Math.floor(fits / FONT_STEP) * FONT_STEP)
}

/** Whether the grid visibly differs from the box, so the view should say why. */
export function hostSizeDiffers(host: GridSize, box: GridSize): boolean {
    return host.cols !== box.cols || host.rows !== box.rows
}
