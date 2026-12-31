import type { Page } from '@playwright/test'

/** The phone's rows moved just now and a press at once is no person's (usePressGuard): waits until they have stood still. */
export const rowsStandStill = (phone: Page): Promise<void> => phone.evaluate(() => new Promise<void>((done) => {
    const STILL_MS = 200
    let places = ''
    let since = performance.now()
    const look = (): void => {
        const now = Array.from(document.querySelectorAll('[data-press]'), (row) => Math.round(row.getBoundingClientRect().top)).join()
        if (now !== places) [places, since] = [now, performance.now()]
        if (performance.now() - since >= STILL_MS) done()
        else requestAnimationFrame(look)
    }
    look()
}))
