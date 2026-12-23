import { test, expect } from '@playwright/test'
import { readFoldedBotItems } from '../../src/renderer/src/hooks/useFoldedBotItems'

/** T900 — the kept folds of a bot's items list (d1831b21): known parts only, in list order; anything else is no fold. */
test('T900 kept folds are read defensively', () => {
    expect(readFoldedBotItems(null)).toEqual([])
    expect(readFoldedBotItems('["done","needs-you","needs-you","other",3]')).toEqual(['needs-you', 'done'])
    for (const raw of ['', '{', '{"done":true}', '"done"', 'null']) expect(readFoldedBotItems(raw), raw).toEqual([])
})
