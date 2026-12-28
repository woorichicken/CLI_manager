import type { IBuffer, IBufferCell, IBufferLine } from '@xterm/headless'
import { createHash } from 'node:crypto'
import { readOpencodePrompt, type OpenCodeFrame } from './opencodePrompt'

type Panel = OpenCodeFrame & { escape?: 'close' | 'dismiss' }
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const background = (cell: IBufferCell) => cell.getBgColorMode() + '/' + cell.getBgColor()
const foreground = (cell: IBufferCell) => cell.getFgColorMode() + '/' + cell.getFgColor()

function styleAt(line: IBufferLine, offset: number) {
    let index = 0
    for (let col = 0; col < line.length; col++) {
        const cell = line.getCell(col)
        if (!cell?.getWidth()) continue
        if (index === offset) {
            const bg = background(cell)
            let end = col + 1
            while (end < line.length && background(line.getCell(end)!) === bg) end++
            return { bg, fg: foreground(cell), bold: !!cell.isBold(), backgroundColumns: end - col }
        }
        index += cell.getChars().length || 1
    }
}

function sidebarEdge(line: IBufferLine, border: number): number | undefined {
    const panel = styleAt(line, border)
    if (!panel) return
    const edge = border + panel.backgroundColumns
    if (edge + 2 >= line.length || line.translateToString(false, edge, edge + 2) !== '  ') return
    const gap = background(line.getCell(edge)!)
    if (gap !== background(line.getCell(edge + 1)!) || background(line.getCell(edge + 2)!) !== panel.bg) return
    return edge
}

function terminalOnly(session: string, rows: string[], permission: boolean, title = 'OpenCode question'): Panel {
    const dialog = hash([session, 'terminal', rows])
    return {
        menu: {
            agent: 'opencode', kind: permission ? 'permission' : 'question',
            question: permission ? 'Permission required' : title,
            context: [], options: [], multi: false, answerable: false, dialog, signature: dialog
        }
    }
}

export function readOpencodePanel(buffer: IBuffer, session: string): Panel | null {
    if (buffer.type !== 'alternate') return null
    const line = (row: number) => buffer.getLine(buffer.viewportY + row)!
    let bottom = buffer.length - buffer.viewportY - 1
    while (bottom >= 0 && !line(bottom).translateToString(true).trim()) bottom--
    if (bottom < 0) return null
    const border = line(bottom).translateToString(true).match(/^\s*┃/)?.[0]
    if (!border) return null
    const edge = sidebarEdge(line(bottom), border.length - 1)
    const rows = Array.from({ length: bottom + 1 }, (_, row) => line(row).translateToString(true, 0, edge))
    const trailing = rows[bottom].slice(border.length).trimEnd()
    if (trailing && !/^ {8,}\S/.test(trailing)) return null
    const header = rows.findLastIndex(row => /^\s*┃  (Questions|△ Permission required)\s*$/.test(row))
    const footer = rows[bottom - 1]?.trimEnd() ?? ''
    if (header < 0) {
        if (trailing) return null
        const first = rows.findLastIndex(row => /^\s*┃  1\. /.test(row))
        const title = rows[first - 2]?.trimEnd().match(/^\s*┃  (.+[?？])$/)?.[1]
        return /^\s*┃  ↑↓ select\s+enter submit\s+esc dismiss$/.test(footer) && rows.some(row => /^\s*→ Asked 1 question\s*$/.test(row))
            ? terminalOnly(session, rows, false, title) : null
    }
    const panel = rows.slice(header, bottom)
    if (!panel.every(row => row.startsWith(border))) return null
    if (!/\besc (?:close|dismiss)$/.test(footer) && !/enter confirm$/.test(footer)) {
        const prior = rows.slice(0, header).findLast(row => !/^\s*┃?\s*$/.test(row))
        if (!/^\s*→ Asked \d+ questions?\s*$/.test(prior ?? '') && !rows[header].includes('△')) return null
    }
    const permission = rows[header].includes('△')
    const fallback = () => terminalOnly(session, panel, permission)
    if (trailing) return fallback()
    const style = (row: number, offset: number) => styleAt(line(row), offset)
    const frame = readOpencodePrompt(rows, style, session)
    if (!frame) return fallback()
    if (permission) return frame
    if (frame.menu.kind === 'review') return { ...frame, escape: 'dismiss' }

    const muted = style(header, rows[header].indexOf('Questions'))?.fg
    const numbered = panel.flatMap((row, i) => {
        const number = /^\s*┃  (\d+)\. /.exec(row)
        if (!number) return []
        return [{ number: Number(number[1]), colour: style(header + i, row.indexOf(number[1]))?.fg }]
    })
    const { menu } = frame
    if (!muted || numbered.length !== menu.options.length || numbered.some((item, i) => !item.colour || item.number !== menu.options[i].number)) return fallback()
    const focus = numbered.filter(item => item.colour !== muted)
    if (focus.length !== 1) return fallback()
    const selected = focus[0].number
    const options = menu.options.map(option => ({ ...option, selected: option.number === selected }))
    return {
        ...frame, escape: frame.editing === undefined ? 'dismiss' : 'close',
        menu: { ...menu, options, signature: hash([menu.signature, selected]) }
    }
}
