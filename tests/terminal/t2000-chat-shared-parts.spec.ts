import fs from 'fs'
import path from 'path'
import { test, type Page } from '@playwright/test'
import { MAC, MAC_SCENES, PHONE, SCENES, chatEntry, sceneOf, show } from './fixtures/chat-parts-page'
import { openComponentPage } from './fixtures/component-page'

/**
 * T2000–T2003 — The Chat's buttons and fields are the shared ones (components/ui) on the Mac, what is typed and answered
 * goes as before, and the phone, which draws the same Chat, keeps its own look. The real ChatView with a stand-in transport.
 *
 * `T2000_SHOTS=<folder>` keeps a picture of every scene, `T2000_LABEL` names them; with `CLIMANAGER_TEST_APP_ROOT=<an older
 * checkout>` the same scenes are drawn by that one.
 */

const shots = process.env.T2000_SHOTS
test('T2000 pictures of every scene', async () => {
    test.skip(!shots, 'set T2000_SHOTS')
    test.setTimeout(120_000)
    fs.mkdirSync(shots!, { recursive: true })
    const label = process.env.T2000_LABEL ?? 'after'
    const [mac, phone] = await Promise.all([openComponentPage(chatEntry(MAC), { appStyles: true }), openComponentPage(chatEntry(PHONE), { appStyles: true })])
    const take = async (page: Page, name: string): Promise<void> => {
        await page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }' })
        await page.screenshot({ path: path.join(shots!, `${name}-${label}.png`) })
    }
    try {
        await Promise.all([
            (async () => {
                for (const width of [1280, 900]) for (const [name, bring] of Object.entries(MAC_SCENES)) {
                    const page = await show(mac, sceneOf(name), { width, zoom: name === 'thread-300' ? '3' : undefined })
                    await bring(page)
                    await take(page, `mac-${width}-${name}`)
                }
            })(),
            (async () => {
                for (const [theme, mouse] of [['light', '0'], ['dark', '0'], ['light', '1']]) for (const [name, bring] of Object.entries(SCENES)) {
                    const page = await show(phone, sceneOf(name), { width: 390, height: 780, phone: '1', theme, mouse })
                    await bring(page)
                    await take(page, `phone-${theme}${mouse === '1' ? '-mouse' : ''}-${name}`)
                }
            })()
        ])
    } finally {
        await Promise.all([mac.close(), phone.close()])
    }
})
