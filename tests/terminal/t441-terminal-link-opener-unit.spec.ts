import { test, expect } from '@playwright/test'
import { opensInOwnApp } from '../../src/shared/fileKinds'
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

    test('a name without an extension, or a dot folder, is not a document', () => {
        expect(opensInOwnApp('/tmp/pdf')).toBe(false)
        expect(opensInOwnApp('/tmp/.pdf')).toBe(false)
        expect(opensInOwnApp('/tmp/a.pdf/notes')).toBe(false)
    })
})
