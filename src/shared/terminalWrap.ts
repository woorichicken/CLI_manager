/** The part of xterm's IBufferLine this reads. */
export interface WrapLine {
    readonly isWrapped: boolean
    getCell(x: number): { getChars(): string; getWidth(): number } | undefined
}

/**
 * How many of a row's `cols` cells belong to the line when the rows a terminal wrapped are joined. A wide character
 * (한글) that does not fit the last cell goes to the next row and xterm leaves the cell empty: nobody printed it, so it
 * is not a space. A printed space is a character and stays. xterm's own reflow asks the same (`getWrappedLineTrimmedLength`).
 */
export function wrappedRowCells(line: WrapLine, next: WrapLine | undefined, cols: number): number {
    if (!next?.isWrapped || next.getCell(0)?.getWidth() !== 2) return cols
    const edge = line.getCell(cols - 1)
    return edge?.getWidth() === 1 && edge.getChars() === '' ? cols - 1 : cols
}
