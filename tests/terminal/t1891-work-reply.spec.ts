import { expect } from '@playwright/test'
import { lastWordsOf } from '../../src/renderer/src/hooks/useLastWords'
import { workTest as test } from './fixtures/work-list'

test('T1891 waits for the remote copy and replies inline only to the named turn', async ({ work: { page } }) => {
    const row = page.locator('[data-work-turn="studio"]')
    const review = page.locator('[data-work-turn="review"]')
    await expect(row).not.toContainText('Previous turn')
    await expect(review.locator('[data-work-turn-text]')).toHaveText('검토를 마쳤습니다. 다음 화면도 볼까요?')
    await expect(row.locator('[data-work-turn-text]')).toHaveText('일정표를 만들었습니다. 금요일에 공유할까요?')
    await row.locator('[data-work-turn-reply]').click()
    const box = row.getByTestId('inbox-reply-input')
    await expect(box).toBeFocused()
    await expect(page.locator('[data-session-peek]')).toHaveCount(0)
    for (const text of ['question', 'draft']) {
        await box.fill(text)
        await box.press('Enter')
        await expect(row.getByRole('status')).toContainText('Blocked by ' + text)
        await expect(box).toHaveValue(text)
    }
    await box.press('Escape')
    await row.locator('[data-work-turn-reply]').click()
    await expect(box).toHaveValue('draft')
    await box.fill('uncertain')
    await box.press('Enter')
    await expect(row.getByRole('status')).toContainText('Check the session')
    await box.fill('studio')
    await box.press('Enter')
    await expect(row).toHaveCount(0)
    await review.locator('[data-work-turn-reply]').click()
    await review.getByTestId('inbox-reply-input').fill('review')
    await review.getByTestId('inbox-reply-send').click()
    await expect(review).toHaveCount(0)
})

test('T1891 a short question stays visible after a long paragraph', () => {
    const text = 'We checked all open sessions. '.repeat(15) + 'Which one should we keep?'
    expect(lastWordsOf({ turns: [{ role: 'assistant', ts: null, parts: [{ kind: 'text', text }] }] })).toBe('Which one should we keep?')
})
