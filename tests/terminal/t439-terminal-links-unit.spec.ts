import { test, expect } from '@playwright/test'
import { Terminal } from '@xterm/headless'
import type { ILink, ILinkProvider, Terminal as XtermTerminal } from '@xterm/xterm'
import { registerFilePathLinks } from '../../src/renderer/src/utils/filePathLinkProvider'

/**
 * T439 (unit) — terminal ⌘-click file path link detection:
 *   - Korean (NFC and macOS NFD Jamo) absolute paths + image/document extensions (.jpg, .PNG, .pdf, .webp, .docx, .hwpx)
 *   - ~/ home-relative Korean image/document paths
 *   - Claude Code hard-broken indented continuation rows (reusing terminalPathSelection stitch rules)
 *   - Korean particles immediately after extension (e.g. `.jpg를`, `.pdf에서`)
 *   - URL false-positive guards (http/https/file URLs with Korean segments or image/code extensions must not match)
 */

async function draw(lines: string[], cols = 110): Promise<Terminal> {
    const term = new Terminal({ cols, rows: 24, allowProposedApi: true })
    await new Promise<void>((resolve) => term.write(lines.join('\r\n'), resolve))
    return term
}

function provideLinks(term: Terminal, lineNumber: number): ILink[] {
    let captured: ILinkProvider | null = null
    const adapter = {
        buffer: term.buffer,
        cols: term.cols,
        registerLinkProvider: (provider: ILinkProvider) => {
            captured = provider
            return { dispose: () => undefined }
        }
    } as unknown as XtermTerminal
    registerFilePathLinks(adapter, '/tmp')
    if (!captured) throw new Error('provider was not registered')
    let found: ILink[] = []
    ;(captured as ILinkProvider).provideLinks(lineNumber, (links) => {
        found = links ?? []
    })
    return found
}

test.describe('T439 terminal file path links (unit)', () => {
    test('recognizes Korean absolute paths with image and document extensions (including uppercase and Korean particles)', async () => {
        const nfdName = '비교표'.normalize('NFD')
        const term = await draw([
            '- 보낼 사진 1: /private/tmp/board/1-비교표-시안.jpg (비교표 A~D)',
            `문서 /Users/test/Downloads/${nfdName}-최종.PDF에서 확인하세요`,
            '홈 경로 ~/Desktop/화면캡처.PNG · /tmp/보고서.hwpx · /tmp/표.xlsx',
            '코드 src/main/index.ts:42:7'
        ], 120)

        expect(provideLinks(term, 1).map((l) => l.text)).toEqual(['/private/tmp/board/1-비교표-시안.jpg'])
        expect(provideLinks(term, 2).map((l) => l.text)).toEqual([`/Users/test/Downloads/${nfdName}-최종.PDF`])
        expect(provideLinks(term, 3).map((l) => l.text)).toEqual(['~/Desktop/화면캡처.PNG', '/tmp/보고서.hwpx', '/tmp/표.xlsx'])
        expect(provideLinks(term, 4).map((l) => l.text)).toEqual(['src/main/index.ts:42:7'])
    })

    test('stitches hard-broken indented continuation rows (Claude Code 110-col layout) from either row', async () => {
        const SOP = '/private/tmp/claude-501/-Users-jeong-gyeonghun-Downloads-ncdigitec-sop/db469a7d-b42f-47d8-8d40-3ddfd9606a98'
        const term = await draw([
            '  - 보낼 사진 1: /private/tmp/claude-501/-Users-jeong-gyeonghun-Downloads-ncdigitec-sop/db469a7d-b42f-47d8-8d4',
            '    0-3ddfd9606a98/scratchpad/board/send/1-비교표-시안.jpg (비교표 A~D)',
            '  - 보낼 사진 2: /private/tmp/claude-501/-Users-jeong-gyeonghun-Downloads-ncdigitec-sop/db469a7d-b42f-47d8-8d4',
            '    0-3ddfd9606a98/scratchpad/board/send/2-셀프구독-모달-시안.jpg (모달 A~D)'
        ], 110)

        const expected1 = `${SOP}/scratchpad/board/send/1-비교표-시안.jpg`
        const expected2 = `${SOP}/scratchpad/board/send/2-셀프구독-모달-시안.jpg`

        const fromRow1 = provideLinks(term, 1)
        const fromRow2 = provideLinks(term, 2)
        expect(fromRow1.map((l) => l.text)).toEqual([expected1])
        expect(fromRow2.map((l) => l.text)).toEqual([expected1])
        expect(fromRow1[0].range.start.y).toBe(1)
        expect(fromRow1[0].range.end.y).toBe(2)

        const fromRow3 = provideLinks(term, 3)
        expect(fromRow3.map((l) => l.text)).toEqual([expected2])
        expect(fromRow3[0].range.start.y).toBe(3)
        expect(fromRow3[0].range.end.y).toBe(4)
    })

    test('does not false-match URLs containing Korean segments, image extensions, or .com/.c', async () => {
        const term = await draw([
            'https://github.com/woorichicken/CLI_manager/blob/main/src/main/index.ts',
            'https://example.com/한글폴더/1-비교표-시안.jpg',
            'http://localhost:3000/assets/logo.png?v=1',
            'file:///private/tmp/사진.png',
            '(https://example.com/a.jpg) /tmp/진짜-시안.jpg'
        ], 120)

        expect(provideLinks(term, 1)).toEqual([])
        expect(provideLinks(term, 2)).toEqual([])
        expect(provideLinks(term, 3)).toEqual([])
        expect(provideLinks(term, 4)).toEqual([])
        expect(provideLinks(term, 5).map((l) => l.text)).toEqual(['/tmp/진짜-시안.jpg'])
    })

    test('computes wide-character-safe xterm coordinates for Korean filenames', async () => {
        // "/tmp/한.jpg": '/' col 0 (1), 't' 1, 'm' 2, 'p' 3, '/' 4, '한' 5..6 (width 2), '.' 7, 'j' 8, 'p' 9, 'g' 10
        // 1-based inclusive xterm range: start.x = 1, end.x = 11
        const term = await draw(['/tmp/한.jpg'], 80)
        const links = provideLinks(term, 1)
        expect(links).toHaveLength(1)
        expect(links[0].range).toEqual({ start: { x: 1, y: 1 }, end: { x: 11, y: 1 } })
    })
})
