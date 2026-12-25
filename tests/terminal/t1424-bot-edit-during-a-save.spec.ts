import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1424 — words typed into a bot's file while an earlier save is still on its way are not thrown away when that save ends. */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useBotEdit } from '@r/components/Bots/useBotEdit'

let file = { text: 'first', revision: 'r1' }
let finish = () => {}
let fail = () => {}
type File = typeof file
// as on the bot screen: what was read is kept outside the editor, which is made anew for each bot
function Editor({ name, current, setCurrent }: { name: string; current: File; setCurrent: (file: File) => void }) {
    const edit = useBotEdit(name + ':memory', current, (text) => new Promise((done) => { fail = () => done({ ok: false, message: 'no' }); finish = () => { file = { text, revision: 'r2' }; done({ ok: true }) } }), async () => setCurrent(file))
    if (edit.text === null) return <button id="edit" onClick={edit.start}>Edit</button>
    return <div><textarea value={edit.text} readOnly={edit.saving} onChange={(event) => edit.change(event.target.value)} /><button id="save" onClick={() => void edit.save()}>Save</button></div>
}
function Page() {
    const [bot, setBot] = useState('scout')
    const [current, setCurrent] = useState(file)
    Object.assign(window, { pick: setBot, finish: () => finish(), fail: () => fail() })
    return <Editor key={bot} name={bot} current={current} setCurrent={setCurrent} />
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Probe = { pick: (bot: string) => void; finish: () => void; fail: () => void }
let view: ComponentPage

test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => { await view.page.reload() })
test.afterAll(async () => view.close())

const pick = (bot: string): Promise<void> => view.page.evaluate((name) => (window as unknown as Probe).pick(name), bot)
const finish = (): Promise<void> => view.page.evaluate(() => (window as unknown as Probe).finish())
const box = () => view.page.locator('textarea')

async function saveAndComeBack(): Promise<void> {
    await view.page.locator('#edit').click()
    await box().fill('second')
    await view.page.locator('#save').click()
    await pick('keeper')
    await expect(view.page.locator('#edit')).toBeVisible()
    await pick('scout')
}

test('T1424 no word the box took after coming back is lost when that save ends', async () => {
    await saveAndComeBack()
    await box().focus()
    await view.page.keyboard.press('End')
    await view.page.keyboard.type(' and a third')
    // the box waits for the save, as it does for the one who stayed: then no word was taken, and the file has what was sent
    if ((await box().inputValue()) === 'second') {
        await expect(box()).toHaveAttribute('readonly', '')
        await finish()
        await view.page.locator('#edit').click()
        await expect(box()).toHaveValue('second')
        await expect(box()).toBeEditable()
        return
    }
    await finish()
    await view.page.waitForTimeout(100)
    await pick('keeper')
    await expect(view.page.locator('#edit')).toBeVisible()
    await pick('scout')
    await expect(box()).toHaveValue('second and a third')
})

test('T1424 with nothing typed since, the draft is gone once it is saved', async () => {
    await saveAndComeBack()
    await finish()
    await view.page.waitForTimeout(100)
    await pick('keeper')
    await pick('scout')
    await expect(view.page.locator('#edit')).toBeVisible()
})

test('T1424 a save that fails after coming back leaves the words and lets them be edited', async () => {
    await saveAndComeBack()
    await view.page.evaluate(() => (window as unknown as Probe).fail())
    await expect(box()).toHaveValue('second')
    await expect(box()).toBeEditable()
})
