import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult } from './helpers'

/**
 * T1553 (app) — pictures and documents open in the Mac's own app when they are that themselves. Nothing is opened here:
 * `shell.openPath` and `shell.showItemInFolder` only write down what they were asked, and the editor is a script that does.
 */

let ctx: LaunchResult | null = null
let root = ''

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
})

const WRITE_ALIAS = `ObjC.import('Foundation')
function run([to, name]) {
    const data = $.NSURL.fileURLWithPath(to).bookmarkDataWithOptionsIncludingResourceValuesForKeysRelativeToURLError($.NSURLBookmarkCreationSuitableForBookmarkFile, $(), $(), null)
    return $.NSURL.writeBookmarkDataToURLOptionsError(data, $.NSURL.fileURLWithPath(name), 0, null)
}`

test('T1553 pictures and documents open in the Mac\'s own app only when they are that themselves', async () => {
    test.skip(process.platform !== 'darwin', 'Finder aliases')
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t1553-')))
    const at = (name: string): string => path.join(root, name)
    for (const name of ['real.pdf', 'real.png', 'real.docx', 'run.command', 'a.pkg', 'a.dmg', 'a.zip', 'notes.md', 'page.html']) fs.writeFileSync(at(name), 'x')
    fs.mkdirSync(at('Some.app'))
    fs.mkdirSync(at('folder'))
    const link = (name: string, to: string): void => fs.symlinkSync(at(to), at(name))
    const alias = (name: string, to: string): void => void execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', WRITE_ALIAS, at(to), at(name)])
    for (const to of ['run.command', 'a.pkg', 'a.dmg', 'Some.app']) link(`link-${to}.pdf`, to)
    for (const to of ['run.command', 'a.pkg', 'Some.app']) alias(`alias-${to}.pdf`, to)
    link('latest.pdf', 'real.pdf')
    link('latest.png', 'real.docx')
    link('latest.dmg', 'a.dmg')
    link('here', 'folder')
    fs.writeFileSync(at('sealed.txt'), 'x', { mode: 0o000 })
    link('link-sealed.pdf', 'sealed.txt')
    fs.mkdirSync(at('locked'), { mode: 0o000 })
    fs.mkdirSync(at('shut'))
    fs.writeFileSync(at('shut/in.txt'), 'x')
    fs.chmodSync(at('shut'), 0o000)

    const editorLog = at('editor.log')
    fs.writeFileSync(at('editor.sh'), `#!/bin/sh\necho "$2" >> '${editorLog}'\n`, { mode: 0o755 })
    ctx = await launchAppWithWorkspaces([{ id: 'w', name: 'T1553WS', path: root, sessions: [{ id: 's', name: 'T1553' }] }], { settings: { defaultEditor: 'custom', customEditorPath: at('editor.sh') }, env: { ARTIFACT_DOCK_SOCKET: at('no.sock') } })
    const { app, page } = ctx
    await app.evaluate(({ shell }) => {
        const asked = { opened: [] as string[], shown: [] as string[] }
        ;(globalThis as unknown as { __asked: typeof asked }).__asked = asked
        shell.openPath = async (file: string) => (asked.opened.push(file), '')
        shell.showItemInFolder = (file: string) => void asked.shown.push(file)
    })
    type Api = { api: Record<'openTerminalFileLink' | 'openChatPath', (file: string, second: string) => Promise<unknown>> }
    const press = async (call: 'openTerminalFileLink' | 'openChatPath', name: string): Promise<string> => {
        fs.rmSync(editorLog, { force: true })
        await app.evaluate(() => {
            const { __asked } = globalThis as unknown as { __asked: { opened: string[]; shown: string[] } }
            __asked.opened.length = __asked.shown.length = 0
        })
        await page.evaluate(([one, file, second]) => (window as unknown as Api).api[one as 'openChatPath'](file, second), [call, at(name), call === 'openChatPath' ? 's' : root])
        const { opened, shown } = await app.evaluate(() => (globalThis as unknown as { __asked: { opened: string[]; shown: string[] } }).__asked)
        const edited = fs.existsSync(editorLog) ? fs.readFileSync(editorLog, 'utf8').trim().split('\n') : []
        return [...opened.map((one) => `open ${path.basename(one)}`), ...shown.map((one) => `show ${path.basename(one)}`), ...edited.map((one) => `edit ${path.basename(one)}`)].join(', ')
    }
    const other = ['link-run.command.pdf', 'link-a.pkg.pdf', 'link-a.dmg.pdf', 'alias-run.command.pdf', 'alias-a.pkg.pdf', 'alias-Some.app.pdf']
    const itself = { 'real.pdf': 'open real.pdf', 'real.png': 'open real.png', 'real.docx': 'open real.docx', 'latest.pdf': 'open real.pdf', 'latest.png': 'open real.docx' }

    for (const name of other) expect.soft(await press('openTerminalFileLink', name), `link ${name}`).toBe(`edit ${name}`)
    for (const [name, asked] of Object.entries(itself)) expect.soft(await press('openTerminalFileLink', name), `link ${name}`).toBe(asked)
    expect.soft(await press('openTerminalFileLink', 'link-Some.app.pdf')).toBe('')

    // every kind it opened before, it still opens
    const before = { ...itself, 'a.zip': 'open a.zip', 'a.dmg': 'open a.dmg', 'latest.dmg': 'open a.dmg', 'notes.md': 'open notes.md', 'page.html': 'open page.html', folder: 'open folder', here: 'open folder' }
    for (const [name, asked] of Object.entries(before)) expect.soft(await press('openChatPath', name), name).toBe(asked)
    // what may not be read is told by its name and kind, without being opened
    expect.soft(await press('openChatPath', 'locked')).toBe('open locked')
    expect.soft(await press('openChatPath', 'link-sealed.pdf')).toBe('show link-sealed.pdf')
    expect.soft(await press('openTerminalFileLink', 'link-sealed.pdf')).toBe('edit link-sealed.pdf')
    const preview = (name: string) => page.evaluate((file) => window.api.readFileContent(file), at(name))
    expect.soft(await preview('shut/in.txt')).toEqual({ success: false, error: 'File not found' })
    expect.soft(await preview('none.txt')).toEqual({ success: false, error: 'File not found' })
    fs.chmodSync(at('shut'), 0o700)
    fs.chmodSync(at('locked'), 0o700)
})
