import React from 'react'
import type { ChecklistItem } from '../../../../shared/types'
import { canSendAnswerAgain, isItemClosed } from '../../../../shared/bots'

const REASONS: Record<string, string> = {
    awaiting_input: 'the session was showing another question',
    input_busy: 'its input box had text in it'
}

export const whyNotDelivered = (note: string): string => REASONS[note.split(':')[0]] ?? note.replace(/^\w+: /, '')

/** Under an answer that did not reach its session: why, and Send again — or, when it may have arrived, Send anyway. */
export function AnswerDelivery({ item, onSendAgain }: { item: ChecklistItem; onSendAgain: (anyway: boolean) => unknown }) {
    const { status, note = '' } = item.answer?.wake ?? {}
    if (status !== 'failed' || isItemClosed(item)) return null
    const again = canSendAnswerAgain(item)
    return (
        <p data-testid="checklist-answer-failed" title={note} className="text-[10px] leading-4 text-red-300 break-words">
            {again ? 'Not delivered' : 'Not confirmed — look in the session'}: {whyNotDelivered(note)}
            <button data-testid="checklist-answer-again" onClick={() => onSendAgain(!again)} className="ml-1.5 underline hover:text-red-200">{again ? 'Send again' : 'Send anyway (may arrive twice)'}</button>
        </p>
    )
}
