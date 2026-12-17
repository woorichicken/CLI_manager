import { test, expect } from '@playwright/test'
import { CLISessionTracker } from '../../src/main/CLISessionTracker'
import { agentOfCommand } from '../../src/shared/gettingStarted'

/**
 * T515 — fb-1217 W3 finding: an agent typed by a quoted path (`'/opt/homebrew/bin/codex'`, or a path with a blank a
 * template or a person quotes) is still that agent. The shell takes the quotes off before it runs the program, so the
 * tracker reads its words the same way: Codex's start (the agent-pending Chat), Claude's `--session-id` rewrite and a
 * template's agent mark. Unquoted paths and bare names stay as they were; a quoted non-agent stays nothing.
 */

test.describe('T515 a quoted agent path', () => {
    test('Codex starts: single quotes, double quotes, a blank in the path, and unquoted as before', () => {
        const tracker = new CLISessionTracker()
        expect(tracker.isCodexStart("'/opt/homebrew/bin/codex'")).toBe(true)
        expect(tracker.isCodexStart('"/opt/homebrew/bin/codex"')).toBe(true)
        expect(tracker.isCodexStart("'/Applications/My Tools/codex' --model gpt-5")).toBe(true)
        expect(tracker.isCodexStart('"/Applications/My Tools/codex"')).toBe(true)
        expect(tracker.isCodexStart('cd ~/project && "/opt/homebrew/bin/codex"')).toBe(true)
        expect(tracker.isCodexStart('/opt/homebrew/bin/codex')).toBe(true)
        expect(tracker.isCodexStart('codex')).toBe(true)
        expect(tracker.isCodexStart("'/opt/homebrew/bin/codex' exec 'say hi'")).toBe(false)
        expect(tracker.isCodexStart("'/usr/bin/codexx'")).toBe(false)
        expect(tracker.isCodexStart("echo '/opt/homebrew/bin/codex'")).toBe(false)
    })

    test('Claude by a quoted path gets its --session-id like a bare claude; a quoted print run does not', () => {
        const tracker = new CLISessionTracker()
        const quoted = tracker.rewriteCommand("'/Users/me/.local/bin/claude'")
        expect(quoted?.cliToolName).toBe('claude')
        expect(quoted?.command).toMatch(/^'\/Users\/me\/\.local\/bin\/claude' --session-id [0-9a-f-]{36}$/)
        expect(tracker.rewriteCommand('"/Applications/My Tools/claude" --model opus')?.cliToolName).toBe('claude')
        expect(tracker.rewriteCommand('/Users/me/.local/bin/claude')?.cliToolName).toBe('claude')
        expect(tracker.rewriteCommand("'/Users/me/.local/bin/claude' -p 'hi'")).toBeNull()
        expect(tracker.rewriteCommand("'/usr/bin/vim'")).toBeNull()
    })

    test('a quoted claude path that already names its conversation keeps it: no second --session-id', () => {
        const tracker = new CLISessionTracker()
        const id = '00000000-0000-4000-8000-0000000c5151'
        for (const line of [
            `"/opt/claude" --resume ${id}`,
            `"/opt/claude" --resume=${id}`,
            `'/opt/claude' --session-id ${id}`,
            `'/opt/claude' --session-id=${id}`,
            `"/Applications/My Tools/claude" -r ${id}`,
            `claude --resume=${id}`,
            `claude --session-id=${id}`
        ]) expect(tracker.rewriteCommand(line), line).toBeNull()
        expect(tracker.rewriteCommand('"/opt/claude" --model=opus')?.cliToolName).toBe('claude')
    })

    test('an alias is the shell\'s only for a bare word: quoted or escaped it names a program of that name', () => {
        const tracker = new CLISessionTracker()
        tracker.setAliases({ cldy: 'claude --dangerously-skip-permissions', cx: 'codex' })
        expect(tracker.rewriteCommand("'cldy'")).toBeNull()
        expect(tracker.rewriteCommand('"cldy"')).toBeNull()
        expect(tracker.rewriteCommand('\\cldy')).toBeNull()
        expect(tracker.isCodexStart("'cx'")).toBe(false)
        expect(tracker.isCodexStart('"cx"')).toBe(false)
        expect(tracker.isCodexStart('\\cx')).toBe(false)
        expect(tracker.codexResume("'cx' resume 00000000-0000-4000-8000-0000000c5150")).toBeNull()
        expect(tracker.rewriteCommand('/tmp/cldy')).toBeNull()
        expect(tracker.rewriteCommand('./cldy')).toBeNull()
        expect(tracker.isCodexStart('/tmp/cx')).toBe(false)
        expect(tracker.isCodexStart('./cx')).toBe(false)
        expect(tracker.codexResume('./cx resume 00000000-0000-4000-8000-0000000c5150')).toBeNull()
        expect(tracker.rewriteCommand('cldy')?.cliToolName).toBe('claude')
        expect(tracker.isCodexStart('cx')).toBe(true)
        expect(tracker.isCodexStart('cd ~/p && cx')).toBe(true)
        expect(tracker.isCodexStart("'/opt/homebrew/bin/codex'")).toBe(true)
        expect(tracker.rewriteCommand("'/Users/me/.local/bin/claude'")?.cliToolName).toBe('claude')
        expect(tracker.codexResume('cx resume 00000000-0000-4000-8000-0000000c5150')?.id).toBe('00000000-0000-4000-8000-0000000c5150')
    })

    test('a template\'s agent mark reads through the quotes', () => {
        expect(agentOfCommand("'/opt/homebrew/bin/codex'")).toBe('codex')
        expect(agentOfCommand('"/Applications/My Tools/claude" --model opus')).toBe('claude')
        expect(agentOfCommand('/opt/homebrew/bin/agy')).toBe('agy')
        expect(agentOfCommand("'/opt/x/opencode'")).toBe('opencode')
        expect(agentOfCommand("'/usr/bin/vim'")).toBeNull()
    })
})
