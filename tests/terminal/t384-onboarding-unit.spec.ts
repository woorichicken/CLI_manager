import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { BUILTIN_AGENT_TEMPLATES, builtinTemplateOf, builtinTemplatesFor, skillInstallPathsFor, unknownAgentCliStatuses } from '../../src/shared/gettingStarted'
import {
    SKILLS_CLI_AGENT,
    defaultMainAgent,
    finishOnboarding,
    mapIntroDue,
    readOnboardingState,
    skillInstallCommandFor,
    type OnboardingState
} from '../../src/shared/onboarding'
import { OnboardingStore, SkillInstaller, type InstallShell } from '../../src/main/Onboarding'

/**
 * T384 First run (onboarding-1206) without Electron: the main agent's place in the + menu, the skill install
 * command per agent, the stored state, when the Map tip is owed, and the installer judged by the file it leaves.
 */

test.describe('main agent', () => {
    test('the + menu puts the main agent first and keeps the rest in their order', () => {
        expect(builtinTemplatesFor([], 'codex').map((t) => t.agent)).toEqual(['codex', 'claude', 'agy', 'opencode'])
        expect(builtinTemplatesFor([], 'opencode').map((t) => t.agent)).toEqual(['opencode', 'claude', 'codex', 'agy'])
        expect(builtinTemplatesFor([]).map((t) => t.agent)).toEqual(['claude', 'codex', 'agy', 'opencode'])
        const own = [{ id: 'mine', name: 'Codex fast', icon: 'code', description: '', command: 'codex --fast' }]
        expect(builtinTemplatesFor(own, 'codex').map((t) => t.agent)).toEqual(['claude', 'agy', 'opencode'])
        expect(builtinTemplateOf('agy')).toBe(BUILTIN_AGENT_TEMPLATES[2])
    })

    test('the wizard selects the earlier answer, else the first agent found, else Claude Code', () => {
        const none = unknownAgentCliStatuses()
        expect(defaultMainAgent(none)).toBe('claude')
        expect(defaultMainAgent({ ...none, claude: 'missing', codex: 'installed', agy: 'installed' })).toBe('codex')
        expect(defaultMainAgent({ ...none, claude: 'installed' }, 'opencode')).toBe('opencode')
    })

    test('the install command names each agent the way the skills CLI does', () => {
        expect(SKILLS_CLI_AGENT).toEqual({ claude: 'claude-code', codex: 'codex', agy: 'antigravity', opencode: 'opencode' })
        expect(skillInstallCommandFor('agy')).toBe('npx skills add woorichicken/climanager-session@climanager-session -g -a antigravity -y')
        expect(skillInstallCommandFor('claude')).toBe('npx skills add woorichicken/climanager-session@climanager-session -g -a claude-code -y')
    })
})

test.describe('stored state', () => {
    test('a stored value is read field by field', () => {
        expect(readOnboardingState(null)).toEqual({})
        expect(readOnboardingState({ mainAgent: 'gpt', finishedAt: 'x', mapIntro: 'later' })).toEqual({})
        expect(readOnboardingState({ mainAgent: 'agy', finishedAt: 5, skippedAt: 3, mapIntro: 'shown' }))
            .toEqual({ mainAgent: 'agy', finishedAt: 5, skippedAt: 3, mapIntro: 'shown' })
    })

    test('finishing owes the Map tip once; skipping does not', () => {
        const finished = finishOnboarding({}, { mainAgent: 'codex', skipped: false }, 10)
        expect(finished).toEqual({ mainAgent: 'codex', finishedAt: 10, mapIntro: 'pending' })
        expect(finishOnboarding({ mapIntro: 'shown' }, { mainAgent: 'codex', skipped: false }, 20).mapIntro).toBe('shown')
        expect(finishOnboarding({}, { mainAgent: 'claude', skipped: true }, 30)).toEqual({ mainAgent: 'claude', skippedAt: 30 })
        // a bare «Skip setup» chose nothing: the + menu keeps its order (independent review 12-07)
        expect(finishOnboarding({ mainAgent: 'agy' }, { skipped: true }, 40)).toEqual({ mainAgent: 'agy', skippedAt: 40 })
        expect(finishOnboarding({}, { skipped: true }, 40)).toEqual({ skippedAt: 40 })
    })

    test('the Map tip waits for a session on screen and nothing else of the first run', () => {
        const owed: OnboardingState = { mapIntro: 'pending' }
        const clear = { sessionShown: true, firstRunOpen: false, checklistShown: false }
        expect(mapIntroDue(owed, clear)).toBe(true)
        expect(mapIntroDue({ mapIntro: 'shown' }, clear)).toBe(false)
        expect(mapIntroDue({}, clear)).toBe(false)
        expect(mapIntroDue(owed, { ...clear, sessionShown: false })).toBe(false)
        expect(mapIntroDue(owed, { ...clear, firstRunOpen: true })).toBe(false)
        expect(mapIntroDue(owed, { ...clear, checklistShown: true })).toBe(false)
    })

    test('the store latches «shown» and writes nothing when the tip is not owed', () => {
        let saved: unknown = { mapIntro: 'pending', mainAgent: 'codex' }
        let writes = 0
        const store = new OnboardingStore({ load: () => saved, save: (state) => { saved = state; writes += 1 }, now: () => 7 })
        expect(store.mapIntroShown()).toEqual({ mapIntro: 'shown', mainAgent: 'codex' })
        expect(store.mapIntroShown().mapIntro).toBe('shown')
        expect(writes).toBe(1)
        expect(store.finish({ mainAgent: 'agy', skipped: false })).toEqual({ mapIntro: 'shown', mainAgent: 'agy', finishedAt: 7 })
    })
})

test.describe('skill installer', () => {
    let home: string
    test.beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 't384-')) })
    test.afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

    const writer = (dir: string): InstallShell => async () => {
        const file = path.join(home, dir, 'climanager-session', 'SKILL.md')
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, 'x')
        return { code: 0, stderr: '', timedOut: false }
    }

    test('installed means the SKILL.md is there, and the command run is the agent’s own', async () => {
        const scripts: string[] = []
        const run: InstallShell = async (shell, script, timeout) => {
            scripts.push(`${shell}|${script}|${timeout > 60_000}`)
            return writer('.gemini/config/skills')(shell, script, timeout)
        }
        const result = await new SkillInstaller({ shell: '/bin/zsh', home: () => home, run }).install('agy')
        expect(result).toEqual({ status: 'installed', path: path.join(home, '.gemini/config/skills/climanager-session/SKILL.md') })
        expect(scripts).toEqual(['/bin/zsh|npx skills add woorichicken/climanager-session@climanager-session -g -a antigravity -y|true'])
    })

    test('exit 0 with no file is not installed; 127 is no npx; a failure carries its last line', async () => {
        const silent: InstallShell = async () => ({ code: 0, stderr: '', timedOut: false })
        expect(await new SkillInstaller({ shell: 'sh', home: () => home, run: silent }).install('codex')).toMatchObject({ status: 'failed', reason: 'not-found' })
        const noNpx: InstallShell = async () => ({ code: 127, stderr: 'zsh: command not found: npx', timedOut: false })
        expect(await new SkillInstaller({ shell: 'sh', home: () => home, run: noNpx }).install('codex')).toMatchObject({ status: 'failed', reason: 'no-npx' })
        const broken: InstallShell = async () => ({ code: 1, stderr: 'npm warn\n\x1b[31mERR network unreachable\x1b[0m\n\n', timedOut: false })
        const failed = await new SkillInstaller({ shell: 'sh', home: () => home, run: broken }).install('codex')
        expect(failed).toMatchObject({ status: 'failed', reason: 'failed' })
        expect(failed.status === 'failed' && failed.message.endsWith('ERR network unreachable')).toBe(true)
        const slow: InstallShell = async () => ({ code: null, stderr: '', timedOut: true })
        expect(await new SkillInstaller({ shell: 'sh', home: () => home, run: slow }).install('codex')).toMatchObject({ reason: 'timeout' })
    })

    test('each agent looks only where the skills CLI puts its skill', async () => {
        expect(skillInstallPathsFor('agy', '/h')).toEqual(['/h/.gemini/config/skills/climanager-session/SKILL.md'])
        expect(skillInstallPathsFor('claude', '/h')).toEqual(['/h/.claude/skills/climanager-session/SKILL.md'])
        await writer('.claude/skills')('sh', '', 0)
        const installer = new SkillInstaller({ shell: 'sh', home: () => home })
        expect(installer.installedPath('claude')).not.toBeNull()
        expect(installer.installedPath('codex')).toBeNull()
        expect(installer.installedPath('agy')).toBeNull()
    })

    test('npx missing from the login shell is asked again in an interactive one (nvm in .zshrc)', async () => {
        const calls: boolean[] = []
        const run: InstallShell = async (shell, script, timeout, interactive) => {
            calls.push(!!interactive)
            if (!interactive) return { code: 127, stderr: 'zsh: command not found: npx', timedOut: false }
            return writer('.agents/skills')(shell, script, timeout)
        }
        expect(await new SkillInstaller({ shell: 'sh', home: () => home, run }).install('codex')).toMatchObject({ status: 'installed' })
        expect(calls).toEqual([false, true])
    })

    test('one install at a time', async () => {
        let release: () => void = () => {}
        const gate = new Promise<void>((resolve) => { release = resolve })
        const run: InstallShell = async (shell, script, timeout) => { await gate; return writer('.agents/skills')(shell, script, timeout) }
        const installer = new SkillInstaller({ shell: 'sh', home: () => home, run })
        const first = installer.install('codex')
        expect(await installer.install('codex')).toMatchObject({ reason: 'busy' })
        release()
        expect(await first).toMatchObject({ status: 'installed' })
    })

    test('test mode never runs the shell: refused without a fake, the fake writes where the CLI would', async () => {
        let ran = 0
        const run: InstallShell = async () => { ran += 1; return { code: 0, stderr: '', timedOut: false } }
        expect(await new SkillInstaller({ shell: 'sh', home: () => home, run, testMode: true }).install('codex')).toMatchObject({ reason: 'refused' })
        const fake = new SkillInstaller({ shell: 'sh', home: () => home, run, testMode: true, fake: 'ok' })
        expect(await fake.install('claude')).toEqual({ status: 'installed', path: path.join(home, '.claude/skills/climanager-session/SKILL.md') })
        expect(await new SkillInstaller({ shell: 'sh', home: () => home, run, testMode: true, fake: 'no-npx' }).install('codex')).toMatchObject({ reason: 'no-npx' })
        expect(ran).toBe(0)
        const real = new SkillInstaller({ shell: 'sh', home: () => home, run: writer('.agents/skills'), testMode: true, fake: 'real' })
        expect(await real.install('codex')).toMatchObject({ status: 'installed' })
    })
})
