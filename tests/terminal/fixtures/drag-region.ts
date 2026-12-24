import type { Locator } from '@playwright/test'

/**
 * Whether a real mouse press on the middle of an element would move the window instead of reaching it. Electron adds up
 * the page's `app-region` boxes in document order — drag boxes in, no-drag boxes out — and gives what is left to the
 * window manager, whatever is painted there; an element with neither says nothing about its own box. Playwright's clicks
 * skip the window manager, so they land even there.
 */
export function movesTheWindow(target: Locator): Promise<boolean> {
    return target.evaluate((el) => {
        const box = el.getBoundingClientRect()
        const x = box.left + box.width / 2
        const y = box.top + box.height / 2
        let drags = false
        for (const each of Array.from(document.querySelectorAll('*'))) {
            const region = getComputedStyle(each).getPropertyValue('-webkit-app-region') || getComputedStyle(each).getPropertyValue('app-region')
            if (region !== 'drag' && region !== 'no-drag') continue
            const r = each.getBoundingClientRect()
            if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) drags = region === 'drag'
        }
        return drags
    })
}
