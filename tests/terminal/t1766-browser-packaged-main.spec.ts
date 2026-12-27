import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import ts from 'typescript'

const root = path.resolve(__dirname, '../..')
const builtApp = process.env.CLIMANAGER_TEST_APP_ROOT ?? root

test('T1766 the main bundle imports only packages shipped by electron-builder', () => {
    const packageFiles = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8')
    const shipped = new Set(
        Array.from(packageFiles.matchAll(/^  - node_modules\/((?:@[^/]+\/)?[^/]+)\/\*\*\/\*$/gm), (match) => match[1])
    )
    expect(shipped.size).toBeGreaterThan(0)
    const main = path.join(builtApp, 'out/main')
    expect(fs.existsSync(path.join(main, 'index.js')), 'Build the app before running T1766').toBe(true)

    const missing = new Set<string>()
    for (const file of fs.readdirSync(main, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.js'))) {
        const ast = ts.createSourceFile(file, fs.readFileSync(path.join(main, file), 'utf8'), ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
        const check = (node: ts.Node): void => {
            if (ts.isCallExpression(node)) {
                const loader = node.expression
                const specifier = node.arguments[0]
                const loadsModule = loader.kind === ts.SyntaxKind.ImportKeyword ||
                    (ts.isIdentifier(loader) && (loader.text === 'require' || loader.text === '__require'))
                if (loadsModule && specifier && ts.isStringLiteralLike(specifier)) {
                    const name = specifier.text
                    const parts = name.split('/')
                    const packageName = parts.slice(0, name.startsWith('@') ? 2 : 1).join('/')
                    if (!name.startsWith('.') && !path.isAbsolute(name) &&
                        !isBuiltin(name) && !['electron', 'original-fs'].includes(packageName) && !shipped.has(packageName)) {
                        missing.add(`${file}: ${name}`)
                    }
                }
            }
            ts.forEachChild(node, check)
        }
        check(ast)
    }
    expect([...missing].sort()).toEqual([])

    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    expect(manifest.dependencies.tldts, 'tldts is supplied by the main bundle').toBeUndefined()
    expect(manifest.devDependencies.tldts).toBeDefined()
})

test('T1766 the private extension bridge ships with the application', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    expect(manifest.devDependencies['electron-chrome-extensions']).toBe('4.10.0')
    expect(manifest.dependencies['electron-chrome-extensions']).toBeUndefined()
    const main = path.join(builtApp, 'out/main')
    expect(fs.existsSync(path.join(main, 'chrome-extension-api.preload.js'))).toBe(true)
    const bundled = fs.readdirSync(main, { recursive: true, encoding: 'utf8' })
        .filter(name => name.endsWith('.js'))
        .map(name => fs.readFileSync(path.join(main, name), 'utf8'))
    expect(bundled.some(text => text.includes('crx-mv3-preload'))).toBe(true)
    expect(bundled.some(text => text.includes('tabs.insertCSS'))).toBe(false)
    expect(bundled.some(text => /runtime\.(connectNative|sendNativeMessage)|class NativeMessagingHost/.test(text))).toBe(false)
})
