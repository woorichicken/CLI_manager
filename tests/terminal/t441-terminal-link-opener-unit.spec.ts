import { test, expect } from '@playwright/test'
import { isFinderAlias, isWhatItsNameSays, opensInOwnApp, SYSTEM_TYPES } from '../../src/shared/fileKinds'
import { FILE_EXTENSIONS } from '../../src/renderer/src/utils/filePathLinkProvider'

/**
 * T441 (unit) — where a ⌘-clicked terminal file link opens: every extension the link pattern accepts is
 * either a picture/document (the Mac's own app, as Chat sends a PDF) or text/code (the code editor).
 */

const OWN_APP = [
    'jpeg', 'jpg', 'png', 'gif', 'webp', 'avif', 'heic', 'heif', 'svg', 'ico', 'bmp', 'tiff', 'tif',
    'pdf', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'hwpx', 'hwp', 'rtf'
]
const TEXT = ['csv', 'tsv', 'txt', 'xml', 'log', 'md', 'mdx', 'html', 'htm', 'json', 'ts', 'tsx', 'py', 'sh', 'env', 'yaml']

test.describe('T441 terminal link opener', () => {
    test('every extension the link pattern accepts is classified', () => {
        const accepted = FILE_EXTENSIONS.split('|')
        for (const ext of OWN_APP) expect(accepted, ext).toContain(ext)
        for (const ext of accepted) {
            expect(opensInOwnApp(`/tmp/x.${ext}`), ext).toBe(OWN_APP.includes(ext))
        }
    })

    test('text and code stay in the editor', () => {
        for (const ext of TEXT) expect(opensInOwnApp(`~/보고서/x.${ext}`), ext).toBe(false)
    })

    test('upper case, Korean names and relative paths', () => {
        expect(opensInOwnApp('~/Downloads/1-비교표-시안.JPG')).toBe(true)
        expect(opensInOwnApp('docs/보고서.Pdf')).toBe(true)
        expect(opensInOwnApp('src/main/index.ts')).toBe(false)
    })

    test('a name and what it leads to: a picture or a document, or the same kind', () => {
        for (const real of ['/x/b.pdf', '/x/b.PNG', '/x/b.hwp']) expect(isWhatItsNameSays('/x/a.pdf', real), real).toBe(true)
        for (const real of ['/x/b.command', '/x/b.pkg', '/x/b.dmg', '/x/b.zip', '/x/B.app', '/x/b']) expect(isWhatItsNameSays('/x/a.pdf', real), real).toBe(false)
        for (const kind of [...SYSTEM_TYPES, 'md', 'html']) expect(isWhatItsNameSays(`/x/a.${kind}`, `/x/b.${kind}`), kind).toBe(true)
        expect(isWhatItsNameSays('/x/here', '/y/folder')).toBe(true)
    })

    test('a Finder alias is known by its first bytes', () => {
        const bytes = (text: string): Uint8Array => Uint8Array.from(text, (ch) => ch.charCodeAt(0))
        expect(isFinderAlias(bytes('book\0\0\0\0mark\0\0'))).toBe(true)
        for (const text of ['', 'book', 'bookmark', '%PDF-1.4 book', 'a book of marks']) expect(isFinderAlias(bytes(text)), text).toBe(false)
    })

    test('a name without an extension, or a dot folder, is not a document', () => {
        expect(opensInOwnApp('/tmp/pdf')).toBe(false)
        expect(opensInOwnApp('/tmp/.pdf')).toBe(false)
        expect(opensInOwnApp('/tmp/a.pdf/notes')).toBe(false)
    })
})
