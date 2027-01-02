import type { ConversationTurn, WorkTurnInfo } from '../shared/conversation'
import { INTERRUPTED_TEXT, userTurnWords } from '../renderer/src/components/ChatView/chatLib'
import { lastAnswerOf, TURNS_READ } from '../renderer/src/utils/lastWords'

export { WORK_TURN_LIMIT } from '../renderer/src/utils/lastWords'
const DAY_MS = 24 * 60 * 60 * 1000
const REQUEST = /[?？](?=[\s*_)\]]|$)|정해\s*주|골라\s*주|알려\s*주세요|말씀해\s*주|답을\s*주|확인\s*부탁|승인/u

function asksQuestion(answer: ConversationTurn | undefined): boolean {
    if (!answer || answer.done?.noReply) return false
    let fence = ''
    for (const part of answer.parts) {
        if (part.kind !== 'text' || part.error || part.phase === 'commentary') continue
        if (!fence && !REQUEST.test(part.text) && !/(`{3}|~{3})/.test(part.text)) continue
        for (const line of part.text.split(/\r?\n/)) {
            const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
            if (fence) {
                if (marker?.startsWith(fence) && line.trim() === marker) fence = ''
                continue
            }
            if (marker) {
                fence = marker
                continue
            }
            if (/^\s*>/.test(line) || !REQUEST.test(line)) continue
            const prose = line
                .replace(/``[^`]*``|`[^`]*`/g, ' ')
                .replace(/\[[^[\]]*\]\([^)]*\)|(?:https?:\/\/|www\.)\S+/gi, ' ')
                .replace(/「[^「」]*」|『[^『』]*』|“[^“”]*”|‘[^‘’]*’|"[^"]*"|(?<!\w)'[^']*'(?!\w)/g, ' ')
            if (REQUEST.test(prose)) return true
        }
    }
    return false
}

function humanInput(turn: ConversationTurn): boolean {
    return turn.role === 'user' && !turn.via && turn.parts.some((part) =>
        part.kind === 'image' || (part.kind === 'text' && !!part.text.trim() && !INTERRUPTED_TEXT.test(part.text.trim())))
}

export function workTailDepth(turns: readonly ConversationTurn[]): 'more' | 'full' | 'enough' {
    const human = turns.findLastIndex(humanInput)
    if (human < 0) return 'more'
    if (turns[human].queued || !Number.isFinite(Date.parse(turns[human].ts ?? ''))) return 'full'
    if (!userTurnWords(turns[human]).trim() || turns.slice(human).some(turn => turn.via)) return 'full'
    const answer = turns.findLastIndex(turn => !!lastAnswerOf({ turns: [turn] }))
    if (answer <= human || answer < turns.length - TURNS_READ) return 'full'
    return human === 0 ? 'more' : 'enough'
}

export function completeWorkTail(turns: readonly ConversationTurn[]): boolean {
    return workTailDepth(turns) === 'enough'
}

export function workTurnInfo(turns: readonly ConversationTurn[], incomplete: boolean, truncated = false): WorkTurnInfo {
    const work: WorkTurnInfo = { unknown: incomplete, asks: false }
    const human = turns.findLastIndex(humanInput)
    if (human >= 0) {
        const at = Date.parse(turns[human].ts ?? '')
        if (Number.isFinite(at)) work.lastHumanAt = at
        else work.unknown = true
    }
    let latest = true
    let cutoff = -Infinity
    let answer: ConversationTurn | undefined
    for (let i = turns.length - 1; i >= 0; i--) {
        if (!latest && i < human) break
        const turn = turns[i]
        if (turn.role === 'assistant') {
            answer ??= turn
            continue
        }
        if (turn.queued || (!turn.via && !humanInput(turn))) continue
        if (turn.via?.client === 'notice' && (!answer || answer.done?.noReply)) {
            answer = undefined
            continue
        }
        const at = Date.parse(answer?.done?.at ?? answer?.end_ts ?? turn.done?.at ?? '')
        if (latest) {
            if (Number.isFinite(at)) cutoff = at - DAY_MS
            if (truncated && human < 0) {
                const oldest = Date.parse(turns[0].ts ?? '')
                if (!Number.isFinite(oldest) || oldest > cutoff) work.unknown = true
            }
            if (turn.via) work.via = turn.via
            if (!answer && !turn.done?.noReply) work.unknown = true
            work.asks = asksQuestion(answer)
            latest = false
        } else if (Number.isFinite(at)) {
            if (at <= cutoff) break
            if (work.lastHumanAt !== undefined && at >= work.lastHumanAt && at - work.lastHumanAt < DAY_MS) work.previousHumanTurnAt ??= at
            if (work.previousAskAt === undefined && asksQuestion(answer)) work.previousAskAt = at
            if (work.previousAskAt !== undefined && (work.lastHumanAt === undefined || work.previousHumanTurnAt !== undefined)) break
        }
        answer = undefined
    }
    if (latest) work.unknown = true
    return work
}
