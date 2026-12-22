import { test, expect } from '@playwright/test'
import { sessionStatusShown, type UserSettings } from '../../src/shared/types'
import { applySettingsPatch } from '../../src/main/settingsApi'

/**
 * T810 — fb-1222 4e0e385f: «클로드코드 등 질문으로 멈춰 있다면 다른 색상으로» — the sidebar's status dots are on unless the
 * person turned them off (person, 2026-12-22). A saved false stays off.
 *
 * Fails on origin/main: there is no sessionStatusShown, and an unset value read as off.
 */

test('unset reads as on, a saved choice wins', () => {
    expect(sessionStatusShown(undefined)).toBe(true)
    expect(sessionStatusShown(null)).toBe(true)
    expect(sessionStatusShown({})).toBe(true)
    expect(sessionStatusShown({ showSessionStatus: true })).toBe(true)
    expect(sessionStatusShown({ showSessionStatus: false })).toBe(false)
})

test('null over the Control API goes back to the default: on', () => {
    const saved = { theme: 'dark', fontSize: 14, showSessionStatus: false } as unknown as UserSettings
    const result = applySettingsPatch(saved, { showSessionStatus: null })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect('showSessionStatus' in result.next).toBe(false)
    expect(sessionStatusShown(result.next)).toBe(true)
})
