import type { PromptMenu, PromptOption } from '../../../shared/conversation'

export const ROW_ANSWER_MAX = 4

export function rowAnswerChoices(prompt: PromptMenu | null | undefined): PromptOption[] {
    if (!prompt || !prompt.answerable || prompt.multi || prompt.kind !== 'question') return []
    if (prompt.steps && prompt.steps.length > 1) return []
    const choices = prompt.options.filter((option) => !option.custom)
    return choices.length > 0 && choices.length <= ROW_ANSWER_MAX ? choices : []
}

export function rowAnswerText(option: PromptOption): string {
    return option.number !== null ? `${option.number}. ${option.label}` : option.label
}
