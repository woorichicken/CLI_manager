import { expect, test } from '@playwright/test'
import vm from 'node:vm'
import { popupSizeScript } from '../../src/main/browser/browserScripts'

test('T1906 — compact layout stays the same size after the viewport catches up', () => {
    const published: string[] = []
    const frames: Array<() => void> = []
    const listeners = new Map<string, () => void>()
    let domChanged: () => void
    let popup = { width: 750, height: 600 }
    let viewport = { ...popup }
    let overflowHeight = popup.height
    let scrollY = 0
    const box = () => ({ left: 0, top: -scrollY, right: popup.width, bottom: popup.height - scrollY, ...popup })
    const body = {
        children: [{ getBoundingClientRect: box }],
        getBoundingClientRect: box,
        computedStyleMap: () => new Map([['width', 'auto'], ['height', 'auto']])
    }
    const context = {
        document: {
            body,
            documentElement: {
                get scrollWidth() { return Math.max(popup.width, viewport.width) },
                get scrollHeight() { return Math.max(overflowHeight, viewport.height) }
            }
        },
        scrollX: 0,
        get scrollY() { return scrollY },
        get innerWidth() { return viewport.width },
        get innerHeight() { return viewport.height },
        getComputedStyle: () => ({ paddingRight: '0px', paddingBottom: '0px', marginRight: '0px', marginBottom: '0px' }),
        ResizeObserver: class { observe() {} },
        MutationObserver: class {
            constructor(onChange: () => void) { domChanged = onChange }
            observe() {}
        },
        requestAnimationFrame: (callback: () => void) => frames.push(callback),
        addEventListener: (event: string, callback: () => void) => listeners.set(event, callback),
        console: { debug: (data: string) => published.push(data) }
    }
    vm.runInNewContext(popupSizeScript('popup:'), context)
    frames.shift()!()
    popup = { width: 300, height: 220 }
    overflowHeight = 336
    domChanged!()
    frames.shift()!()

    const resizeTo = (height: number) => {
        viewport = { width: 300, height }
        listeners.get('resize')!()
        frames.shift()!()
    }
    resizeTo(220)
    resizeTo(336)
    resizeTo(220)

    expect(published).toEqual(['popup:750:600', 'popup:300:220'])

    scrollY = 131
    popup = { width: 840, height: 680 }
    overflowHeight = popup.height
    domChanged!()
    frames.shift()!()
    expect(published.at(-1)).toBe('popup:840:680')
})
