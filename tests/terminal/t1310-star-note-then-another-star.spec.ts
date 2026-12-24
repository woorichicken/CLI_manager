import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'
import { chat, conversation, mockAgent, resize, showChat, starOf, storedStars, turnWith, writeClaude } from './fixtures/starred'

const SESSION = '13100000-0000-4000-8000-00000000a001'

let result: LaunchResult | null = null
let home = ''
test.beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1310-')))
})
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    fs.rmSync(home, { recursive: true, force: true })
})

test('T1310 a note being written on one star is kept when another star is pressed', async () => {
    test.setTimeout(120_000)
    const claudeDir = path.join(home, 'claude')
    const site = path.join(home, 'site')
    fs.mkdirSync(site)
    const file = writeClaude(claudeDir, site, conversation(3), [
        'What is left before the release?', 'Two things: the changelog and the banner.',
        'And after that?', 'Post the note, then watch the error page for an hour.'
    ])
    result = await launchAppWithWorkspaces([{
        id: 'w-site', name: 'site', path: site,
        sessions: [{ id: SESSION, name: 'Release', cliSessionId: conversation(3), cliToolName: 'claude', cliCommand: mockAgent(path.join(home, 'bin'), file) }]
    }], { env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }, settings: { showSessionStatus: false } })
    const { app, page } = result
    await resize(app, 1200, 800)
    await showChat(page, SESSION)
    const line = chat(page).getByTestId('chat-star-note')
    const noteOf = (words: string): string | undefined => storedStars(result!).find((star) => star.text.includes(words))?.note

    await turnWith(page, 'Two things').hover()
    await starOf(page, 'Two things').click()
    await line.click()
    await page.keyboard.type('for the release post')
    await turnWith(page, 'Post the note').hover()
    await starOf(page, 'Post the note').click()
    await expect.poll(() => storedStars(result!).length).toBe(2)
    await expect.poll(() => noteOf('Two things')).toBe('for the release post')
    expect(noteOf('Post the note')).toBeUndefined()

    // the new star's own line is there and takes a note of its own; its star pressed again takes the star away
    await line.click()
    await page.keyboard.type('watch it')
    await starOf(page, 'Post the note').click()
    await expect.poll(() => storedStars(result!).map((star) => star.note)).toEqual(['for the release post'])
})
