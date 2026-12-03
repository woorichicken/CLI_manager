import { test, expect } from '@playwright/test'
import * as board from '../../src/renderer/src/utils/board'
import { AGENT_CLIS } from '../../src/shared/gettingStarted'

/**
 * T266 — the Board's report fixes of 2026-12-03 (fb-1203), the pure part, without Electron.
 *
 * 172d3f35 「에이전트가 agy 랑 클로드코드밖에 없음」: Agent ▾ listed only the agents some card used. It now lists all
 * five — the agents the app knows, then a plain shell — each with a count, 0 included (the menu greys those out).
 *
 * Fails on the code before this change: `countBoardAgents` and `BOARD_AGENT_CHOICES` do not exist.
 */

test.describe('T266 board fb-1203 (unit)', () => {
    test('Agent ▾ choices: every known agent, then a shell, in a fixed order', () => {
        expect(board.BOARD_AGENT_CHOICES).toEqual(['claude', 'codex', 'agy', 'opencode', 'none'])
        // the app's own list of agents, so a sixth agent added there cannot be missing here unseen
        expect(board.BOARD_AGENT_CHOICES.slice(0, -1)).toEqual([...AGENT_CLIS])
    })

    test('counts per choice, 0 included; no agent counts as a shell', () => {
        // the Mac's shape from the report: Claude Code, Antigravity and shells, no Codex or OpenCode
        const cards = [
            ...Array.from({ length: 58 }, () => 'claude'),
            'agy', 'agy',
            null, null, null, null, null
        ]
        const expected = { claude: 0, codex: 0, agy: 0, opencode: 0, none: 0 } as Record<string, number>
        for (const agent of cards) expected[agent ?? 'none'] += 1
        expect(board.countBoardAgents(cards)).toEqual(expected)
        expect(board.countBoardAgents(cards)).toMatchObject({ codex: 0, opencode: 0 })
        expect(board.countBoardAgents([])).toEqual({ claude: 0, codex: 0, agy: 0, opencode: 0, none: 0 })
    })
})
