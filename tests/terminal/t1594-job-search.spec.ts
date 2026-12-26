import { test, expect } from '@playwright/test'
import { jobMatches } from '../../src/renderer/src/components/LoopDashboard/jobSearch'

test('search requires each word, across fields and Korean normalization forms', () => {
    const matches = (query: string) => jobMatches(query, '주간 점검'.normalize('NFD'), 'Mail the owner', 'Store', 'Studio Mac')
    expect(matches('  STUDIO  mail 점검 store ')).toBe(true)
    expect(matches('주간'.normalize('NFD'))).toBe(true)
    expect(matches('  ')).toBe(true)
    expect(matches('Studio weekly')).toBe(false)
    expect(jobMatches('store', 'Stock', 'Check the shelf', undefined, 'This Mac')).toBe(false)
})
