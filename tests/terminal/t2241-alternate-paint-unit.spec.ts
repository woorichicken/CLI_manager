import { expect, test } from '@playwright/test'
import { Terminal } from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import { serializeTerminal } from '../../src/shared/terminalSnapshot'

const cols = 32
const rows = 8
const write = (term: Terminal, data: string) => new Promise<void>(done => term.write(data, done))
const background = '\x1b[48;2;18;18;18m'
const frame = Array.from({ length: rows }, (_, i) =>
    `\x1b[${i + 1};1H${background}\x1b[K\x1b[3G${i === rows - 2 ? 'esc interrupt' : '한글 ' + i}\x1b[3X`
).join('') + '\x1b[0m\x1b[H'

function cells(term: Terminal) {
    return Array.from({ length: term.rows }, (_, y) => {
        const line = term.buffer.active.getLine(y)!
        return Array.from({ length: term.cols }, (_, x) => {
            const cell = line.getCell(x)!
            return [cell.getChars(), cell.getWidth(), cell.getBgColorMode(), cell.getBgColor()].join('/')
        })
    })
}

for (const width of [cols, cols + 16]) {
    test(`T2241 alternate screen at ${cols} columns after painting ${width} columns`, async () => {
        const options = { rows, allowProposedApi: true, scrollOnEraseInDisplay: true }
        const source = new Terminal({ ...options, cols: width })
        const view = new Terminal({ ...options, cols })
        const serializer = new SerializeAddon()
        source.loadAddon(serializer)
        try {
            await write(source, 'shell\x1b[?1049h\x1b[H' + ' '.repeat(width * rows))
            source.resize(cols, rows)
            await write(source, frame)
            const snapshot = serializeTerminal(serializer, source)
            await write(view, snapshot)
            expect(view.buffer.active.type).toBe('alternate')
            expect(cells(view)).toEqual(cells(source))
            const patch = '\x1b[2;3H새글\x1b[7;8HI'
            await Promise.all([write(source, patch), write(view, patch)])
            expect(cells(view)).toEqual(cells(source))
            await write(view, '\x1b[?1049l')
            expect(view.buffer.active.getLine(0)?.translateToString(true)).toBe('shell')
        } finally {
            view.dispose()
            source.dispose()
        }
    })
}
