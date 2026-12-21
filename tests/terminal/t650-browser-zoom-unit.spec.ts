import { test, expect } from '@playwright/test'
import vm from 'vm'
import { BROWSER_ZOOM_MAX, BROWSER_ZOOM_MIN, browserZoomKey, cleanBrowserZoom, wheelBrowserZoom } from '../../src/shared/browser'
import { nextBrowserZoom } from '../../src/renderer/src/components/Browser/browserZoom'
import { zoomWheelScript } from '../../src/main/browser/browserScripts'

/**
 * T650 — Browser tab page zoom (fb-1218 f0b2f6c1 · 5bb5d757), without Electron: the keys step like a document's, the
 * wheel and a pinch stay within 50–300%, the window's and the API's numbers are checked, and the isolated-world
 * wheel listener takes only the ⌘ / pinch wheels the page left alone.
 */

test('the keys step through Chrome\'s levels and ⌘0 is 100%', () => {
    expect(nextBrowserZoom(1, '=')).toBe(1.1)
    expect(nextBrowserZoom(1.1, '+')).toBe(1.25)
    expect(nextBrowserZoom(1.25, '-')).toBe(1.1)
    expect(nextBrowserZoom(1.37, '-')).toBe(1.25)
    expect(nextBrowserZoom(2.5, '0')).toBe(1)
    expect(nextBrowserZoom(BROWSER_ZOOM_MAX, '=')).toBe(BROWSER_ZOOM_MAX)
    expect(nextBrowserZoom(BROWSER_ZOOM_MIN, '-')).toBe(BROWSER_ZOOM_MIN)
    expect(nextBrowserZoom(1, 'a')).toBeNull()
})

test('a wheel or pinch zooms smoothly and holds the ends', () => {
    const notchIn = Math.round(Math.exp(0.2) * 100) / 100
    expect(wheelBrowserZoom(1, -100)).toBe(notchIn)
    expect(wheelBrowserZoom(1, 100)).toBe(Math.round(Math.exp(-0.2) * 100) / 100)
    expect(wheelBrowserZoom(1, -2)).toBe(1)
    expect(wheelBrowserZoom(2.9, -1000)).toBe(BROWSER_ZOOM_MAX)
    expect(wheelBrowserZoom(0.6, 1000)).toBe(BROWSER_ZOOM_MIN)
})

test('only a number within 50–300% is a zoom', () => {
    expect(cleanBrowserZoom(1.25)).toBe(1.25)
    expect(cleanBrowserZoom(1.234)).toBe(1.23)
    expect(cleanBrowserZoom(0.5)).toBe(0.5)
    expect(cleanBrowserZoom(3)).toBe(3)
    for (const bad of [0.49, 3.01, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, '1.5', null, undefined, {}]) expect(cleanBrowserZoom(bad)).toBeNull()
})

test('the wheel listener logs only ⌘ and pinch wheels the page did not take, and stops their scroll', () => {
    const logged: string[] = []
    const listeners: Array<{ listener: (event: unknown) => void; options: unknown }> = []
    const context = {
        window: { innerHeight: 700, addEventListener: (_type: string, listener: (event: unknown) => void, options: unknown) => listeners.push({ listener, options }) },
        console: { debug: (line: string) => logged.push(line) }
    }
    const script = zoomWheelScript('tag-123:')
    vm.runInNewContext(script, context)
    vm.runInNewContext(script, context)
    expect(listeners).toHaveLength(1)
    expect(listeners[0].options).toEqual({ passive: false })
    const wheel = (init: Record<string, unknown>) => {
        const event = { ctrlKey: false, metaKey: false, defaultPrevented: false, deltaMode: 0, deltaY: 0, prevented: false, preventDefault() { this.prevented = true }, ...init }
        listeners[0].listener(event)
        return event.prevented
    }
    expect(wheel({ metaKey: true, deltaY: -100 })).toBe(true)
    expect(wheel({ ctrlKey: true, deltaY: 4.5 })).toBe(true)
    expect(wheel({ ctrlKey: true, deltaMode: 1, deltaY: -3 })).toBe(true)
    expect(wheel({ metaKey: true, deltaMode: 2, deltaY: 0.5 })).toBe(true)
    expect(wheel({ deltaY: 100 })).toBe(false)
    expect(wheel({ ctrlKey: true, defaultPrevented: true, deltaY: -50 })).toBe(false)
    expect(logged).toEqual(['tag-123:-100', 'tag-123:4.5', 'tag-123:-120', 'tag-123:350'])
})

test('only ⌘ alone (⌘ with or without ⇧ for +) is a zoom key in the page — Ctrl elsewhere', () => {
    const key = (k: string, mods: Partial<Record<'meta' | 'control' | 'alt' | 'shift', boolean>>, mac = true) =>
        browserZoomKey({ key: k, meta: false, control: false, alt: false, shift: false, ...mods }, mac)
    expect(key('=', { meta: true })).toBe('=')
    expect(key('-', { meta: true })).toBe('-')
    expect(key('0', { meta: true })).toBe('0')
    expect(key('+', { meta: true, shift: true })).toBe('+')
    expect(key('+', { meta: true })).toBe('+')
    expect(key('=', { meta: true, alt: true })).toBeNull()
    expect(key('-', { meta: true, alt: true })).toBeNull()
    expect(key('=', { meta: true, control: true })).toBeNull()
    expect(key('-', { meta: true, shift: true })).toBeNull()
    expect(key('0', { meta: true, shift: true })).toBeNull()
    expect(key('=', {})).toBeNull()
    expect(key('=', { control: true })).toBeNull()
    expect(key('a', { meta: true })).toBeNull()
    expect(key('=', { control: true }, false)).toBe('=')
    expect(key('=', { meta: true }, false)).toBeNull()
    expect(key('=', { control: true, meta: true }, false)).toBeNull()
})
