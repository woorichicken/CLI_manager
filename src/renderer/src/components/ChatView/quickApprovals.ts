import type { PromptMenu, PromptOption } from '../../../../shared/conversation'

interface QuickApproval {
    label: string
    name?: string
    option: PromptOption
}

export function quickApprovalOptions(prompt: PromptMenu): QuickApproval[] | null {
    if (prompt.kind !== 'permission' || !prompt.answerable || prompt.multi) return null
    const pair = numberedPair(prompt)
    if (pair) return pair
    const { options } = prompt
    if (options.length < 2 || options.length > 3 || !options.every(o =>
        !o.custom && !o.description && o.checked === undefined && o.label.trim() && o.label.length <= 12)) return null
    return options.map(option => ({ label: option.label, option }))
}

function numberedPair(prompt: PromptMenu): QuickApproval[] | null {
    if (prompt.submitRow) return null
    const { options } = prompt
    if (options.some((o, i) => o.index !== i || o.number !== i + 1 || o.custom || o.checked !== undefined)) return null
    if (options.filter(o => o.selected).length !== 1) return null

    const yes = options.filter(o => o.label === 'Yes' || (prompt.agent === 'codex' && o.label === 'Yes, proceed'))
    const no = options.filter(o => /^No(?:$|,|\s)/.test(o.label))
    if (yes.length !== 1 || no.length !== 1 || yes[0].description || yes[0].escape) return null

    const action = (label: 'Yes' | 'No', option: PromptOption): QuickApproval => ({
        label, option, name: [option.number + '.', option.label, option.description].filter(Boolean).join(' ')
    })
    return [action('Yes', yes[0]), action('No', no[0])]
}
