import fs from 'fs'
import path from 'path'
import { REPO_ROOT, type LaunchOptions, type SeedWorkspace } from '../helpers'

export const THREAD_PARENT = '842a0001-0000-4000-8000-000000000001'
export const THREAD_CHILD = '842b0002-0000-4000-8000-000000000002'
export const COPIED_PAIRS = 30
export const COPIED_TURNS = COPIED_PAIRS * 2
const PARENT_CONVERSATION = '00000000-0000-4000-8000-00000000e842'
const CHILD_CONVERSATION = '00000000-0000-4000-8000-00000000c842'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const STARTED = Date.UTC(2026, 11, 21, 1, 0, 0)
const FORKED = Date.UTC(2026, 11, 21, 3, 0, 0)

type Said = [question: string, answer: string, extra?: { thinking?: string; undated?: true }]

const COPIED: Said[] = Array.from({ length: COPIED_PAIRS }, (_, i): Said => [
    `팀장 질문 ${i + 1}`,
    `팀장 답 ${i + 1}: 공모전 ${i + 1}번 진행 상황입니다.\n\n- 접수 서류를 확인했습니다.\n- 남은 일은 영상 제출 하나입니다.`
])
export const THREAD_SAID: Said[] = [
    ['이 건만 따로 이어서 볼게. 마감이 언제야?', '스레드 답 1: 마감은 12월 27일 18시입니다.\n\n- 영상 30초 이내\n- 접수는 홈페이지에서 합니다.'],
    ['그럼 26일까지 초안 줘', '스레드 답 2: 26일 정오까지 초안을 올리겠습니다.']
]

export const LONG_THREAD_SAID: Said[] = Array.from({ length: 16 }, (_, i): Said => [
    `스레드 질문 ${i + 1}`,
    `스레드 답 ${i + 1}: 초안 ${i + 1}번입니다.\n\n- 자막을 다듬었습니다.\n- 길이는 30초 안입니다.\n- 음악은 다시 고릅니다.`,
    i === 0 ? { thinking: '마감과 길이를 먼저 확인한다' } : i === 2 ? { undated: true } : undefined
])

function records(said: Said[], startedAt: number): string[] {
    return said.flatMap(([question, answer, extra], pair) => [question, answer].map((text, side) => {
        const n = pair * 2 + side
        const base = {
            uuid: `00000000-0000-4000-8000-${String(startedAt / 1000 + n).padStart(12, '0')}`,
            ...(extra?.undated ? {} : { timestamp: new Date(startedAt + n * 1000).toISOString() })
        }
        return JSON.stringify(side === 0
            ? { type: 'user', ...base, message: { role: 'user', content: text } }
            : { type: 'assistant', ...base, message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [...(extra?.thinking ? [{ type: 'thinking', thinking: extra.thinking }] : []), { type: 'text', text }] } })
    }))
}

/** A parent of 30 question/answer pairs and its reply thread: the same pairs copied, as `--fork-session` does, then its own (two pairs unless given). */
export function threadFixture(home: string, own: Said[] = THREAD_SAID): { workspaces: SeedWorkspace[]; options: LaunchOptions } {
    const project = path.join(home, 'project')
    fs.mkdirSync(project, { recursive: true })
    const claudeDir = path.join(home, 'claude')
    const folder = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(folder, { recursive: true })
    const agent = (id: string, lines: string[]): { cliSessionId: string; cliToolName: string; cliCommand: string } => {
        const file = path.join(folder, `${id}.jsonl`)
        fs.writeFileSync(file, lines.join('\n') + '\n')
        return { cliSessionId: id, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${file} --work-ms 300` }
    }
    const copied = records(COPIED, STARTED)
    const anchorTs = (JSON.parse(copied.at(-1)!) as { timestamp: string }).timestamp
    return {
        workspaces: [{ id: 'w-thread', name: 'contest', path: project, sessions: [
            { id: THREAD_PARENT, name: '공모전 팀장', role: 'lead', ...agent(PARENT_CONVERSATION, copied) },
            { id: THREAD_CHILD, name: '공모전 팀장 · thread', role: 'work', ...agent(CHILD_CONVERSATION, [...copied, ...records(own, FORKED + 60_000)]) }
        ] }],
        options: {
            config: { sessionRelations: [{ from: THREAD_PARENT, to: THREAD_CHILD, kind: 'opened', at: FORKED, anchor: { turnTs: anchorTs } }] },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim') }
        }
    }
}
