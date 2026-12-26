import { expect, test } from '@playwright/test'
import { namedSession } from '../../src/main/OpencodeSessionSync'

/** T1514 — the session OpenCode was opened on is read from its options, not from the words of its first prompt. */

test('the session is the one its options name', () => {
    expect(namedSession('opencode --session ses_own --prompt compare with --session ses_other')).toBe('ses_own')
    expect(namedSession('opencode ~/work -s ses_own')).toBe('ses_own')
    for (const args of ['opencode --prompt look at --session ses_other', 'opencode -m a/b --prompt=why does -s ses_other fail', 'opencode --prompt --session=ses_other']) expect(namedSession(args), args).toBeNull()
})
