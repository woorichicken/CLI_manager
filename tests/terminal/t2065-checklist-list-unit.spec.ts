import { expect, test } from '@playwright/test'
import { findInChecklist } from '../../src/renderer/src/components/Checklists/useChecklistFind'
import { workHighlights, workWords } from '../../src/renderer/src/utils/workSearch'

/** T2065 — how words are found and marked. */

test('T2065 words are found as in Work; a text longer in lower case is found and not marked', () => {
    const find = (text: string, query: string) => findInChecklist({ title: '', items: [{ id: 'a', text, createdAt: 1 }] }, workWords(query))
    const marked = (text: string, query: string) => workHighlights(text, workWords(query)).filter((part) => part.hit).map((part) => part.text)
    expect(find('İstanbul', 'İst')).toEqual({ item: 'İstanbul' })
    expect(find('Istanbul', 'İst')).toBeNull()
    expect(find('İ needle', 'needle')).toEqual({ item: 'İ needle' })
    expect(marked('İ needle', 'needle')).toEqual([])
    expect(workHighlights('İ needle', ['needle']).map((part) => part.text).join('')).toBe('İ needle')
    expect(marked('A Needle', 'needle')).toEqual(['Needle'])
})
