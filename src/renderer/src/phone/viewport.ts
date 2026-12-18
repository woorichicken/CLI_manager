// Adapted from ovis src/lib/viewport.ts (https://github.com/devswha/ovis, 3e51902)
// — MIT License, Copyright (c) 2026 devswha. See THIRD_PARTY_NOTICES.md.

/*
 * Sizes the page to the VISUAL viewport while the soft keyboard is up. iOS Safari
 * shrinks window.visualViewport when the keyboard opens but leaves the layout viewport
 * (and 100dvh) at full height, then scrolls the page to show the focused field — which
 * pushes the header off the top and the key bar under the keyboard. Publishing the
 * visual height as --app-height (read by .phone-app in phone.css) and pinning the page at
 * (0, 0) keeps the header, the terminal or chat, and the input in view. Chrome resizes the
 * layout viewport itself (interactive-widget=resizes-content in phone.html), so there the
 * same value changes nothing.
 *
 * ovis's version also measures the standalone status-bar gap and a virtual-keyboard API;
 * this keeps a touch device, a focused text field, and a visual viewport at least 20%
 * shorter than the tallest seen at that width (ovis's remembered unobstructed height).
 */

const KEYBOARD_SHARE = 0.2

/**
 * The keyboard is up: a touch device, a text field focused, and what is on screen at least 20% shorter than the
 * tallest this width has been. Chrome for Android shrinks the window itself (resizes-content), so its own height
 * cannot be the measure there — the tallest one seen at this width is.
 */
export function softKeyboardUp(o: { touch: boolean; typing: boolean; visibleHeight: number; windowHeight: number; tallestAtWidth: number }): boolean {
    if (!o.touch || !o.typing) return false
    const unobstructed = Math.max(o.windowHeight, o.tallestAtWidth)
    return unobstructed - o.visibleHeight > unobstructed * KEYBOARD_SHARE
}

function isTypingField(element: Element | null): boolean {
    if (!element) return false
    if (element instanceof HTMLTextAreaElement) return true
    if (element instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'submit', 'file'].includes(element.type)
    return (element as HTMLElement).isContentEditable === true
}

export function installViewportFix(): void {
    const viewport = window.visualViewport
    const root = document.documentElement
    const touch = window.matchMedia('(pointer: coarse)')
    const tallest = new Map<number, number>()
    const sync = (): void => {
        const height = viewport?.height ?? window.innerHeight
        const width = Math.round(window.innerWidth)
        const tallestAtWidth = Math.max(tallest.get(width) ?? 0, window.innerHeight, height)
        tallest.set(width, tallestAtWidth)
        // What is on screen above the keyboard, for overlays that size to it (the feedback report).
        // 100vh is the large viewport on Chrome for Android and does not shrink for the keyboard.
        root.style.setProperty('--phone-visible-height', `${Math.round(height)}px`)
        const keyboard = softKeyboardUp({ touch: touch.matches, typing: isTypingField(document.activeElement), visibleHeight: height, windowHeight: window.innerHeight, tallestAtWidth })
        root.toggleAttribute('data-keyboard', keyboard)
        if (keyboard) root.style.setProperty('--app-height', `${Math.round(height)}px`)
        else root.style.removeProperty('--app-height')
        if (keyboard) window.scrollTo(0, 0)
    }
    viewport?.addEventListener('resize', sync)
    viewport?.addEventListener('scroll', sync)
    window.addEventListener('resize', sync)
    window.addEventListener('orientationchange', sync)
    document.addEventListener('focusin', sync)
    // focus moving from one field to the next blurs first: read where it landed
    document.addEventListener('focusout', () => window.setTimeout(sync, 0))
    sync()
}
