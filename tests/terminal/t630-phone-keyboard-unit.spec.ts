import { test, expect } from '@playwright/test'
import { softKeyboardUp } from '../../src/renderer/src/phone/viewport'

/**
 * T630 — when the phone counts the keyboard as up (fb-1218b 8762880f · cb0c5a9d), no Electron.
 * The views' bar goes while it is up, so the test is the rule the bar hides by:
 *  - iOS: the window stays tall and only the visual viewport shrinks — up, as before.
 *  - Chrome for Android (resizes-content): the window itself shrinks with the visual viewport. The old rule compared
 *    the two and never saw a keyboard there; the tallest height seen at that width does.
 *  - no text field focused, or a mouse: never up. Less than 20% shorter: not up (the URL bar folding away).
 */

const base = { touch: true, typing: true, visibleHeight: 844, windowHeight: 844, tallestAtWidth: 844 }

test('T630 iOS: the window stays tall, the visual viewport shrinks — up', () => {
    expect(softKeyboardUp({ ...base, visibleHeight: 480 })).toBe(true)
})

test('T630 Chrome: the window shrinks with it — up, measured against the tallest seen at this width', () => {
    expect(softKeyboardUp({ ...base, visibleHeight: 416, windowHeight: 416 })).toBe(true)
    const oldRule = (o: typeof base) => o.touch && o.typing && o.windowHeight - o.visibleHeight > o.windowHeight * 0.2
    expect(oldRule({ ...base, visibleHeight: 416, windowHeight: 416 }), 'the rule before missed it').toBe(false)
})

test('T630 not up: no field, a mouse, or a small change', () => {
    expect(softKeyboardUp({ ...base, typing: false, visibleHeight: 416, windowHeight: 416 })).toBe(false)
    expect(softKeyboardUp({ ...base, touch: false, visibleHeight: 416, windowHeight: 416 })).toBe(false)
    expect(softKeyboardUp({ ...base, visibleHeight: 790, windowHeight: 790 })).toBe(false)
    expect(softKeyboardUp(base)).toBe(false)
})

test('T630 a taller window than any seen (the page grew) counts from itself', () => {
    expect(softKeyboardUp({ ...base, windowHeight: 900, visibleHeight: 900, tallestAtWidth: 844 })).toBe(false)
    expect(softKeyboardUp({ ...base, windowHeight: 900, visibleHeight: 600, tallestAtWidth: 844 })).toBe(true)
})
