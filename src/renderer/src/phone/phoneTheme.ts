import { useSyncExternalStore } from 'react'

export type PhoneTheme = 'light' | 'dark'

export const PHONE_THEME_KEY = 'phone-theme'
export const DEFAULT_PHONE_THEME: PhoneTheme = 'light'

const listeners = new Set<() => void>()
let current: PhoneTheme = read()

function read(): PhoneTheme {
    try {
        return localStorage.getItem(PHONE_THEME_KEY) === 'dark' ? 'dark' : DEFAULT_PHONE_THEME
    } catch {
        return DEFAULT_PHONE_THEME
    }
}

export function applyPhoneTheme(theme: PhoneTheme = current): void {
    document.documentElement.dataset.phoneTheme = theme
    document.documentElement.classList.toggle('dark', theme === 'dark')
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme === 'light' ? '#fcfcfc' : '#0f0f12')
}

export function setPhoneTheme(theme: PhoneTheme): void {
    current = theme
    try {
        localStorage.setItem(PHONE_THEME_KEY, theme)
    } catch {
        // kept for this page only
    }
    applyPhoneTheme(theme)
    for (const listener of listeners) listener()
}

export function usePhoneTheme(): PhoneTheme {
    return useSyncExternalStore(
        (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
        },
        () => current
    )
}
