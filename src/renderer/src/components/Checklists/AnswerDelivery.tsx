import React from 'react'
import type { ChecklistItem } from '../../../../shared/types'
import { canSendAnswerAgain, isItemClosed } from '../../../../shared/bots'

const REASONS: Record<string, string> = {
    awaiting_input: 'the session was showing another question',
    input_busy: 'its input box had text in it'
}

/** Under an answer that did not reach its session: why, and Send again when nothing was typed there. */
export function AnswerDelivery({ item, onSendAgain }: { item: ChecklistItem; onSendAgain: () => unknown }) {
    const { status, note = '' } = item.answer?.wake ?? {}
    if (status !== 'failed' || isItemClosed(item)) return null
    const again = canSendAnswerAgain(item)
    return (
        <p data-testid="checklist-answer-failed" title={note} className="text-[10px] leading-4 text-red-300 break-words">
            {again ? 'Not delivered' : 'Not confirmed — look in the session'}: {REASONS[note.split(':')[0]] ?? note.replace(/^\w+: /, '')}
            {again && <button data-testid="checklist-answer-again" onClick={onSendAgain} className="ml-1.5 underline hover:text-red-200">Send again</button>}
        </p>
    )
}
