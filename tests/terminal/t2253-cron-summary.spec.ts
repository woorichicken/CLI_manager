import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { controlApi } from './fixtures/two-macs'
import { closeApp, launchAppWithWorkspaces, openLoopTab, resizeMainWindow } from './helpers'

/**
 * T2253 — every Autocron job says what it does in one line: on its bot's screen, in the Autocron tab and on the phone.
 * No agent is started. T2253_SHOTS saves captures; T2253_BEFORE=1 only those, for a build without the field.
 */

const OWNER = 'owner-t2253@example.com'
const SHOTS = process.env.T2253_SHOTS ?? ''
const BEFORE = process.env.T2253_BEFORE === '1'
const shot = async (page: Page, name: string): Promise<void> => {
    if (SHOTS) await page.screenshot({ animations: 'disabled', path: path.join(SHOTS, `${BEFORE ? 'before' : 'after'}-${name}.png`) })
}

test('T2253 a line for each job on the bot screen, in the Autocron tab and on the phone', async () => {
    test.setTimeout(100_000)
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2253-')))
    const work = path.join(home, 'work')
    fs.mkdirSync(path.join(home, 'bots', 'store'), { recursive: true })
    fs.mkdirSync(work)
    fs.writeFileSync(path.join(home, 'bots', 'store', 'SOUL.md'), 'You are store.\n')
    fs.writeFileSync(path.join(home, 'bots', 'store', 'MEMORY.md'), '')
    const statusFile = path.join(home, 'tailscale.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, HostName: 'desk', DNSName: 'desk.tail1.ts.net.', OS: 'macOS' }, User: { '42': { LoginName: OWNER } } }))
    const ctx = await launchAppWithWorkspaces([{ id: 'ws', name: '온라인 서점', path: work, sessions: [] }], {
        noTerminals: true,
        settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
        env: { CLIMANAGER_HOME: home, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, ARTIFACT_DOCK_SOCKET: path.join(home, 'none.sock') }
    })
    try {
        const { app, page } = ctx
        const api = await controlApi(home)
        const long = '어제 들어온 주문을 모두 읽고 재고가 모자란 책을 골라 출판사마다 한 통씩 주문 메일 초안을 쓴 다음 팀장에게 확인을 부탁한다'
        const made = async (job: Record<string, unknown>): Promise<string> => {
            const answer = await api('POST', '/v1/crons', { enabled: false, schedule: '5 9 * * 1-5', ...job })
            expect(answer.status, JSON.stringify(answer.json)).toBe(201)
            return answer.json.cron.id
        }
        const ids = {
            written: await made({ name: '아침 점검', mode: 'bot', bot: 'store', prompt: '/store-check morning', summary: '새 주문과 재고를 보고 모자란 책을 알린다' }),
            prompt: await made({ name: '주간 판매 요약', mode: 'bot', bot: 'store', schedule: '0 8 * * 1', prompt: '지난주 판매를 표 하나로 요약해 주세요. 끝나면 팀장에게 보내세요.' }),
            long: await made({ name: '출판사 주문 메일', mode: 'bot', bot: 'store', schedule: '37 10-22/2 * * *', prompt: long }),
            tidy: await made({ name: '서점 기억 정리', mode: 'bot', bot: 'store', schedule: '40 2 * * *', task: 'tidy' }),
            toldTidy: await made({ name: '주말 기억 정리', mode: 'bot', bot: 'store', schedule: '40 2 * * 6', task: 'tidy', summary: '지난 일을 줄이고 겹친 줄을 합친다' }),
            script: await made({ name: '인박스 나누기', agent: 'sh /opt/inbox-dispatch.sh', cwd: work, ownerBot: 'store', schedule: '*/10 * * * *', prompt: 'check' })
        }
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:bots', title: 'Bots' } })))
        await page.locator('[data-bots-page-row="store"]').click()
        const section = page.locator('[data-bot-section="crons"]')
        const row = (id: string) => section.locator(`[data-bot-cron="${id}"]`)
        const line = (id: string) => row(id).locator('[data-bot-cron-about]')
        await expect(row(ids.script)).toBeVisible()
        for (const width of [1440, 1200, 900, 700]) {
            await resizeMainWindow(app, width, 800)
            await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
            await section.evaluate((el) => el.scrollIntoView({ block: 'start' }))
            await page.mouse.move(0, 0)
            await shot(page, `bot-${width}`)
            if (BEFORE) continue
            const rows = await section.locator('[data-bot-cron-summary]').evaluateAll((all) => all.map((el) => ({ height: el.getBoundingClientRect().height, over: el.scrollWidth > el.clientWidth })))
            expect(new Set(rows.map(({ height }) => height)).size, `rows of one height at ${width}`).toBe(1)
            expect(rows.some(({ over }) => over)).toBe(false)
            expect((await line(ids.written).boundingBox())!.width, `room for the line at ${width}`).toBeGreaterThan(width < 900 ? 140 : 130)
            expect((await row(ids.written).locator('[data-bot-cron-name]').boundingBox())!.width, `the name at ${width}`).toBeGreaterThan(40)
            const texts = await section.locator('[data-bot-cron-name], [data-bot-cron-about], [data-bot-cron-state], [data-bot-cron-words]').evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).filter((box) => box.width).map(({ left, right, top, bottom }) => ({ left, right, top, bottom })))
            expect(texts.some((a, i) => texts.some((b, j) => i < j && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)), `no two texts on each other at ${width}`).toBe(false)
        }
        await resizeMainWindow(app, 1200, 800)

        if (!BEFORE) {
            await expect(line(ids.written)).toHaveText('새 주문과 재고를 보고 모자란 책을 알린다')
            await expect(line(ids.prompt)).toHaveText('지난주 판매를 표 하나로 요약해 주세요.')
            await expect(line(ids.long)).toHaveAttribute('title', long)
            await expect(line(ids.tidy)).toHaveText("Tidies the bot's memory")
            await expect(row(ids.tidy).locator('[data-bot-cron-tidy]'), 'its line says it').toHaveCount(0)
            await expect(line(ids.toldTidy)).toHaveText('지난 일을 줄이고 겹친 줄을 합친다')
            await expect(row(ids.toldTidy).locator('[data-bot-cron-tidy]')).toHaveText('tidy-up')
            await expect(line(ids.script), 'a script without a summary shows no command').toHaveCount(0)
            await row(ids.written).locator('[data-bot-cron-summary]').click()
            await expect(row(ids.written).locator('dl')).toContainText('새 주문과 재고를 보고 모자란 책을 알린다')
        }

        await openLoopTab(page)
        await page.getByRole('button', { name: 'Autocron', exact: true }).first().click()
        await page.getByTestId('autocron-item').filter({ hasText: '아침 점검' }).click()
        await shot(page, 'autocron-1200')
        if (!BEFORE) {
            await expect(page.getByTestId('autocron-about')).toHaveText('새 주문과 재고를 보고 모자란 책을 알린다')
            await page.getByTestId('autocron-item').filter({ hasText: '인박스 나누기' }).click()
            await expect(page.getByTestId('autocron-about')).toHaveCount(0)
            await page.getByTestId('autocron-detail').getByRole('button', { name: 'Edit' }).click()
            await page.getByTestId('autocron-summary').fill('인박스의 요청을 봇마다 나눈다')
            await shot(page, 'form-1200')
            await page.getByTestId('autocron-save').click()
            await expect(page.getByTestId('autocron-about')).toHaveText('인박스의 요청을 봇마다 나눈다')
            expect((await api('GET', `/v1/crons/${ids.script}`)).json.cron).toMatchObject({ summary: '인박스의 요청을 봇마다 나눈다', about: '인박스의 요청을 봇마다 나눈다' })
            // an edit that leaves it alone does not put the old one over what someone wrote meanwhile
            await page.getByTestId('autocron-detail').getByRole('button', { name: 'Edit' }).click()
            await expect(page.getByTestId('autocron-summary')).toHaveValue('인박스의 요청을 봇마다 나눈다')
            await api('POST', `/v1/crons/${ids.script}`, { summary: '에이전트가 고친 줄' })
            await page.getByTestId('autocron-name').fill('인박스 나누기 2')
            await page.getByTestId('autocron-save').click()
            await expect(page.getByTestId('autocron-about')).toHaveText('에이전트가 고친 줄')
        }

        await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((state) => state.running))).toBe(true)
        const url = `http://127.0.0.1:${(await page.evaluate(() => window.api.getPhoneState())).port}/`
        const opened = app.waitForEvent('window')
        await app.evaluate(({ BrowserWindow, session }, o) => {
            session.fromPartition('t2253').webRequest.onBeforeSendHeaders((details, callback) =>
                callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
            void new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: 't2253', backgroundThrottling: false } }).loadURL(o.url)
        }, { url, owner: OWNER })
        const phone = await opened
        await phone.getByTestId('phone-list-more').click()
        await phone.getByTestId('phone-jobs-entry').click()
        const job = (id: string) => phone.locator(`[data-testid="phone-job-row"][data-job-id="${id}"]`)
        await expect(job(ids.script)).toBeVisible()
        await shot(phone, 'phone-390')
        if (BEFORE) return
        const boxes = await phone.getByTestId('phone-job-row').evaluateAll((rows) => rows.map((el) => {
            const [box, dot, name] = [el, el.querySelector('.phone-dot')!, el.querySelector('.phone-job-name')!].map((part) => part.getBoundingClientRect())
            return { width: box.width, top: box.top, dotBeside: dot.right < name.left && dot.top < name.bottom, height: box.height }
        }))
        expect(boxes.every(({ width, dotBeside, height }) => width > 380 && dotBeside && height >= 44), 'each job is a row of its own, its dot beside the name').toBe(true)
        expect(new Set(boxes.map(({ top }) => top)).size).toBe(6)
        await expect(job(ids.written).getByTestId('phone-job-about')).toHaveText('새 주문과 재고를 보고 모자란 책을 알린다')
        await expect(job(ids.prompt).getByTestId('phone-job-about')).toHaveText('지난주 판매를 표 하나로 요약해 주세요.')
        expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await job(ids.written).click()
        await expect(phone.getByTestId('phone-job-summary')).toHaveText('새 주문과 재고를 보고 모자란 책을 알린다')
    } finally {
        await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
