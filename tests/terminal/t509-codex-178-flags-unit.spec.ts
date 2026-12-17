import { test, expect } from '@playwright/test'
import { agentResumeInput, decideAgentCommand } from '../../src/shared/agentCommand'

/**
 * T509 — fb-1217-chat W3 measured: a Codex saved as `codex --no-daemon -c model_reasoning_effort=low -a on-request
 * -s read-only` was restarted as a bare `codex` — `--no-daemon` was not a known flag, so the whole command was
 * «not understood» and only the program name was typed, losing the approval and sandbox options. The flags and
 * subcommands are those of `codex --help` 0.178.0 (fb-1217-chat/codex-0.178-help.txt).
 */

const SAVED = 'codex --no-daemon -c model_reasoning_effort=low -a on-request -s read-only'
const UUID = '019b0000-0000-7000-8000-00000000f509'

test.describe('T509 Codex 0.178 flags survive a restart', () => {
    test('--no-daemon with the rest: typed as saved, and the resume target is the only thing taken out', () => {
        expect(decideAgentCommand(SAVED, 'codex')).toEqual({ storedCommand: SAVED, inputCommand: SAVED, recognized: true, confident: true, stripped: false })
        const resumed = decideAgentCommand(`${SAVED} resume ${UUID}`, 'codex')
        expect(resumed).toMatchObject({ inputCommand: SAVED, confident: true, stripped: true })
    })

    test('every value-less flag of 0.178 keeps the command whole', () => {
        for (const flag of ['--no-daemon', '--approve-for-me', '--worktree', '--strict-config', '--dangerously-bypass-hook-trust', '--cloud', '--oss', '--search', '--no-alt-screen', '--dangerously-bypass-approvals-and-sandbox']) {
            const command = `codex ${flag} -a on-request`
            expect(decideAgentCommand(command, 'codex'), flag).toMatchObject({ inputCommand: command, confident: true })
        }
    })

    test('--env takes a value, and a value-less flag given one is not understood', () => {
        expect(decideAgentCommand('codex --cloud --env staging -m gpt-6', 'codex')).toMatchObject({ inputCommand: 'codex --cloud --env staging -m gpt-6', confident: true })
        expect(decideAgentCommand('codex --no-daemon=1', 'codex')).toMatchObject({ inputCommand: 'codex', confident: false })
    })

    test('0.178 subcommands that are no conversation are never typed as one', () => {
        for (const sub of ['agents', 'review', 'plugin', 'remote-control', 'app', 'update', 'doctor', 'queue', 'archive', 'delete', 'unarchive', 'migrate-rollouts', 'migrate-nfs-db', 'exec-server']) {
            expect(decideAgentCommand(`codex -a on-request ${sub}`, 'codex'), sub).toMatchObject({ inputCommand: 'codex', confident: false })
        }
    })

    test('a restart resumes without --worktree: Codex 0.178 refuses it with resume and exits (run 2026-12-17); the rest kept', () => {
        const saved = 'codex --no-daemon --worktree -c model_reasoning_effort=low -a never -s read-only'
        const decision = decideAgentCommand(saved, 'codex')
        expect(decision).toMatchObject({ storedCommand: saved, confident: true })
        expect(agentResumeInput(decision.inputCommand, 'codex', UUID)).toBe(`codex --no-daemon -c model_reasoning_effort=low -a never -s read-only resume ${UUID}`)
        expect(agentResumeInput('codex --no-daemon --strict-config --dangerously-bypass-hook-trust', 'codex', UUID)).toBe(`codex --no-daemon --strict-config --dangerously-bypass-hook-trust resume ${UUID}`)
        expect(agentResumeInput('claude --model opus', 'claude', UUID)).toBe(`claude --model opus --resume ${UUID}`)
    })
})
