import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import type { TerminalMirror } from '../../src/main/TerminalMirror'
import { RemoteFiles, remoteChatPath } from '../../src/main/RemoteFiles'

const HOST_CWD = '/Users/host/project'
const HOST_CWD_2 = '/Users/host/other-repo'
const LOCAL_HOME = '/Users/this-mac'
const LOCAL_CWD = '/Users/this-mac/local-project'

const CUT_HOME_PATH = '~/Downloads/cut-home/report.html'
const CUT_ABS_PATH = '/Users/host/cut-abs/table.json'
const CUT_REL_PATH = 'docs/cut-rel/notes.md'
const UNMENTIONED_PATH = '~/.ssh/id_rsa'
const TOOL_REF = 'toolu_cut_2093'

function writeTranscript(file: string, includeCutTool: boolean): void {
    let counter = 0
    let parent: string | null = null
    const record = (fields: Record<string, unknown>): string => {
        const uuid = `20930000-0000-4000-8000-${String(++counter).padStart(12, '0')}`
        const line = JSON.stringify({
            uuid,
            parentUuid: parent,
            timestamp: new Date(Date.UTC(2026, 11, 30, 1, 0, counter)).toISOString(),
            sessionId: 's',
            ...fields
        })
        parent = uuid
        return line
    }

    const lines = [
        record({ type: 'user', message: { role: 'user', content: 'run the check' } })
    ]
    if (includeCutTool) {
        const wholeOutput = [
            'padding line without any file paths\n'.repeat(160),
            `home: ${CUT_HOME_PATH}`,
            `abs: ${CUT_ABS_PATH}`,
            `rel: ${CUT_REL_PATH}`
        ].join('\n')
        lines.push(
            record({
                type: 'assistant',
                message: {
                    role: 'assistant',
                    model: 'claude-opus-5-5',
                    content: [{ type: 'tool_use', id: TOOL_REF, name: 'Bash', input: { command: 'check' } }],
                    stop_reason: 'tool_use',
                    usage: { input_tokens: 1, output_tokens: 1 }
                }
            }),
            record({
                type: 'user',
                message: {
                    role: 'user',
                    content: [{ type: 'tool_result', tool_use_id: TOOL_REF, content: wholeOutput }]
                }
            }),
            record({
                type: 'assistant',
                message: {
                    role: 'assistant',
                    model: 'claude-opus-5-5',
                    content: [{ type: 'text', text: 'Done.' }],
                    stop_reason: 'end_turn',
                    usage: { input_tokens: 1, output_tokens: 1 }
                }
            })
        )
    } else {
        lines.push(
            record({
                type: 'assistant',
                message: {
                    role: 'assistant',
                    model: 'claude-opus-5-5',
                    content: [{ type: 'text', text: 'Started a fresh conversation.' }],
                    stop_reason: 'end_turn',
                    usage: { input_tokens: 1, output_tokens: 1 }
                }
            })
        )
    }
    fs.writeFileSync(file, lines.join('\n') + '\n')
}

test.describe('T2093 remote chat Show all links', () => {
    test('rewriting an agy step drops paths from the previous expansion', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2093-agy-'))
        const file = path.join(dir, 'ledger.jsonl')
        const step = (target: string) => JSON.stringify({
            step_index: 3, type: 'GENERIC', status: 'DONE', content: 'padding\n'.repeat(850) + target
        }) + '\n'
        const reader = new TranscriptReader({ claudeConfigDir: () => dir, codexHome: () => dir, pinnedFile: () => file })
        const service = new ConversationService({
            session: () => ({ remoteHost: 'peer', cliToolName: 'agy', cliSessionId: 'agy-example' }),
            reader, mirror: {} as TerminalMirror, hasTerminal: () => true, writeInput: () => undefined,
            type: async () => true, onChange: () => undefined, home: LOCAL_HOME
        })
        const prior = '/project/first/report.txt'
        const latest = '/project/other/report.txt'
        const paths = () => service.remoteMentionedPaths('s', HOST_CWD)
        try {
            fs.writeFileSync(file, step(prior))
            expect(await service.getToolOutput('s', 'agy-step:3')).toContain(prior)
            expect((await paths()).has(prior)).toBe(true)
            fs.appendFileSync(file, step(latest))
            expect(reader.read('s', 'agy', 'agy-example')?.turns[0].parts[0]).toMatchObject({ output_ref: 'agy-step:3' })
            const rewritten = await paths()
            expect(rewritten.has(prior)).toBe(false)
            expect(rewritten.has(latest)).toBe(false)
            expect(await service.getToolOutput('s', 'agy-step:3')).toContain(latest)
            expect((await paths()).has(latest)).toBe(true)
        } finally {
            service.forget('s')
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    test('an OpenCode output, which may be rewritten under the same ref, names no remote file', async () => {
        const ref = 'msg_1:prt_1'
        const target = '/project/first/report.txt'
        let remoteHost: string | undefined = 'peer'
        const service = new ConversationService({
            session: () => ({ remoteHost, cwd: LOCAL_CWD, cliToolName: 'opencode', cliSessionId: 'ses_example' }),
            reader: {
                read: () => ({ turns: [{ role: 'assistant', parts: [{ kind: 'tool', name: 'bash', summary: '', input: '', output: 'cut', output_ref: ref }] }], changed: false }),
                toolOutput: async () => `made ${target}`,
                forget: () => undefined
            } as unknown as TranscriptReader,
            mirror: {} as TerminalMirror, hasTerminal: () => true, writeInput: () => undefined,
            type: async () => true, onChange: () => undefined, home: LOCAL_HOME
        })
        expect(await service.getToolOutput('s', ref)).toContain(target)
        expect([...await service.remoteMentionedPaths('s', HOST_CWD)]).toEqual([])
        remoteHost = undefined
        expect([...(await service.mentionedPaths('s')).paths]).toEqual([target])
        service.forget('s')
    })

    test('after Show all, remoteMentionedPaths allows cut ~/, absolute, and relative paths against the current host folder', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2093-'))
        try {
            const file = path.join(dir, 'remote.jsonl')
            writeTranscript(file, true)
            let hostCwd: string | undefined = HOST_CWD

            const reader = new TranscriptReader({
                claudeConfigDir: () => '/nonexistent',
                codexHome: () => '/nonexistent',
                pinnedFile: () => file
            })
            const service = new ConversationService({
                session: () => ({
                    remoteHost: 'host-mac',
                    cwd: LOCAL_CWD,
                    cliToolName: 'claude',
                    cliSessionId: '2093a000-0000-4000-8000-000000000001'
                }),
                reader,
                mirror: {} as TerminalMirror,
                hasTerminal: () => true,
                writeInput: () => undefined,
                type: async () => true,
                onChange: () => undefined,
                home: LOCAL_HOME
            })
            const remoteFiles = new RemoteFiles({
                dir: path.join(dir, 'copies'),
                controlDir: path.join(dir, 'ctl'),
                session: () => ({ host: 'host-mac', cwd: hostCwd }),
                mentioned: (sessionId, cwd) => service.remoteMentionedPaths(sessionId, cwd)
            })

            const read = reader.read('s1', 'claude', '2093a000-0000-4000-8000-000000000001', LOCAL_CWD)
            const toolPart = read?.turns.flatMap((t) => t.parts).find((p) => p.kind === 'tool')
            expect(toolPart?.kind === 'tool' ? toolPart.output_ref : undefined).toBe(TOOL_REF)
            expect(toolPart?.kind === 'tool' ? toolPart.output : '').not.toContain(CUT_HOME_PATH)
            expect(toolPart?.kind === 'tool' ? toolPart.output : '').not.toContain(CUT_ABS_PATH)
            expect(toolPart?.kind === 'tool' ? toolPart.output : '').not.toContain(CUT_REL_PATH)

            const before = await service.remoteMentionedPaths('s1', HOST_CWD)
            for (const raw of [CUT_HOME_PATH, CUT_ABS_PATH, CUT_REL_PATH]) {
                expect(before.has(remoteChatPath(raw, HOST_CWD)), `before: ${raw}`).toBe(false)
                expect(await remoteFiles.phoneNamed('s1', remoteChatPath(raw, HOST_CWD))).toBe(false)
                expect(await remoteFiles.fetch('s1', raw)).toMatchObject({ status: 'refused', reason: 'not_mentioned' })
            }

            const whole = await service.getToolOutput('s1', TOOL_REF)
            expect(whole).toContain(CUT_HOME_PATH)
            expect(whole).toContain(CUT_ABS_PATH)
            expect(whole).toContain(CUT_REL_PATH)

            const after = await service.remoteMentionedPaths('s1', HOST_CWD)
            for (const raw of [CUT_HOME_PATH, CUT_ABS_PATH, CUT_REL_PATH]) {
                expect(after.has(remoteChatPath(raw, HOST_CWD)), `after: ${raw}`).toBe(true)
                expect(await remoteFiles.phoneNamed('s1', remoteChatPath(raw, HOST_CWD))).toBe(true)
            }
            expect(after.has(remoteChatPath(UNMENTIONED_PATH, HOST_CWD))).toBe(false)
            expect(await remoteFiles.phoneNamed('s1', remoteChatPath(UNMENTIONED_PATH, HOST_CWD))).toBe(false)
            expect(await remoteFiles.fetch('s1', UNMENTIONED_PATH)).toMatchObject({ status: 'refused', reason: 'not_mentioned' })
            expect([...after].some((p) => p.includes(LOCAL_HOME) || p.includes(LOCAL_CWD))).toBe(false)

            hostCwd = HOST_CWD_2
            const moved = await service.remoteMentionedPaths('s1', HOST_CWD_2)
            expect(moved.has(remoteChatPath(CUT_HOME_PATH, HOST_CWD_2))).toBe(true)
            expect(moved.has(remoteChatPath(CUT_ABS_PATH, HOST_CWD_2))).toBe(true)
            expect(moved.has(remoteChatPath(CUT_REL_PATH, HOST_CWD_2))).toBe(true)
            expect(moved.has(remoteChatPath(CUT_REL_PATH, HOST_CWD))).toBe(false)
            expect([...moved].some((p) => p.includes(LOCAL_HOME) || p.includes(LOCAL_CWD))).toBe(false)

            const tildeCwd = '~/host-workspace'
            const underTilde = await service.remoteMentionedPaths('s1', tildeCwd)
            expect(underTilde.has(remoteChatPath(CUT_REL_PATH, tildeCwd))).toBe(true)
            expect(underTilde.has('~/host-workspace/docs/cut-rel/notes.md')).toBe(true)

            const noCwd = await service.remoteMentionedPaths('s1', undefined)
            expect(noCwd.has(remoteChatPath(CUT_HOME_PATH, undefined))).toBe(true)
            expect(noCwd.has(remoteChatPath(CUT_ABS_PATH, undefined))).toBe(true)
            expect(noCwd.has(CUT_REL_PATH)).toBe(false)
            expect([...noCwd].some((p) => p.includes(LOCAL_HOME) || p.includes(LOCAL_CWD))).toBe(false)
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    test('remote Show all respects session isolation, conversation changes, and forget', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2093-limits-'))
        try {
            const file1 = path.join(dir, 's1.jsonl')
            const file2 = path.join(dir, 's2.jsonl')
            const file1Changed = path.join(dir, 's1-changed.jsonl')
            writeTranscript(file1, true)
            writeTranscript(file2, true)
            writeTranscript(file1Changed, false)

            let s1File = file1
            let s1CliId = '2093b000-0000-4000-8000-000000000001'
            const service = new ConversationService({
                session: (id) => ({
                    remoteHost: 'host-mac',
                    cwd: LOCAL_CWD,
                    cliToolName: 'claude',
                    cliSessionId: id === 's1' ? s1CliId : '2093b000-0000-4000-8000-000000000002'
                }),
                reader: new TranscriptReader({
                    claudeConfigDir: () => '/nonexistent',
                    codexHome: () => '/nonexistent',
                    pinnedFile: (_id, key) => (key === 's1' ? s1File : file2)
                }),
                mirror: {} as TerminalMirror,
                hasTerminal: () => true,
                writeInput: () => undefined,
                type: async () => true,
                onChange: () => undefined,
                home: LOCAL_HOME
            })

            await service.getToolOutput('s1', TOOL_REF)
            expect((await service.remoteMentionedPaths('s1', HOST_CWD)).has(remoteChatPath(CUT_HOME_PATH, HOST_CWD))).toBe(true)

            const otherSession = await service.remoteMentionedPaths('s2', HOST_CWD)
            for (const raw of [CUT_HOME_PATH, CUT_ABS_PATH, CUT_REL_PATH]) {
                expect(otherSession.has(remoteChatPath(raw, HOST_CWD)), `s2: ${raw}`).toBe(false)
            }

            s1File = file1Changed
            s1CliId = '2093b000-0000-4000-8000-000000000003'
            const afterChange = await service.remoteMentionedPaths('s1', HOST_CWD)
            for (const raw of [CUT_HOME_PATH, CUT_ABS_PATH, CUT_REL_PATH]) {
                expect(afterChange.has(remoteChatPath(raw, HOST_CWD)), `changed: ${raw}`).toBe(false)
            }

            s1File = file1
            s1CliId = '2093b000-0000-4000-8000-000000000001'
            service.forget('s1')
            const afterForget = await service.remoteMentionedPaths('s1', HOST_CWD)
            for (const raw of [CUT_HOME_PATH, CUT_ABS_PATH, CUT_REL_PATH]) {
                expect(afterForget.has(remoteChatPath(raw, HOST_CWD)), `forgot: ${raw}`).toBe(false)
            }
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    test('local sessions resolve Show all paths against this Mac as before', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2093-local-'))
        try {
            const file = path.join(dir, 'local.jsonl')
            const fileChanged = path.join(dir, 'local-changed.jsonl')
            writeTranscript(file, true)
            writeTranscript(fileChanged, false)

            let currentFile = file
            let cliId = '2093c000-0000-4000-8000-000000000001'
            const service = new ConversationService({
                session: () => ({
                    cwd: LOCAL_CWD,
                    cliToolName: 'claude',
                    cliSessionId: cliId
                }),
                reader: new TranscriptReader({
                    claudeConfigDir: () => '/nonexistent',
                    codexHome: () => '/nonexistent',
                    pinnedFile: () => currentFile
                }),
                mirror: {} as TerminalMirror,
                hasTerminal: () => true,
                writeInput: () => undefined,
                type: async () => true,
                onChange: () => undefined,
                home: LOCAL_HOME
            })

            const before = await service.mentionedPaths('local1')
            expect(before.cwd).toBe(LOCAL_CWD)
            expect([...before.paths]).toEqual([])

            await service.getToolOutput('local1', TOOL_REF)
            const after = await service.mentionedPaths('local1')
            expect([...after.paths].sort()).toEqual([
                `${LOCAL_HOME}/Downloads/cut-home/report.html`,
                `${LOCAL_CWD}/${CUT_REL_PATH}`,
                CUT_ABS_PATH
            ].sort())
            expect(after.paths.has(`${LOCAL_HOME}/.ssh/id_rsa`)).toBe(false)

            currentFile = fileChanged
            cliId = '2093c000-0000-4000-8000-000000000002'
            expect([...(await service.mentionedPaths('local1')).paths]).toEqual([])

            currentFile = file
            cliId = '2093c000-0000-4000-8000-000000000001'
            service.forget('local1')
            expect([...(await service.mentionedPaths('local1')).paths]).toEqual([])
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })
})
