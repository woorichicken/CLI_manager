import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import type { ChatPreferences } from '../../../shared/conversation'
import { effectiveVisibility, messageKinds, visibilityPatch, type HideRule, type MessageKind } from '../../../shared/chatVisibility'
import { Button, FindField, SwitchControl } from './ui'
import { RuleDialog } from './ChatView/RuleDialog'
import type { DescribeSetting } from './DictationLanguageSetting'

const names: Record<MessageKind, string> = {
    notice: 'Session notices', hook: 'Text hooks', other: 'Other sessions & API',
    finished: 'Finished sessions', autocron: 'Autocron messages', taskResult: 'Subagent results'
}

export function MessageVisibilitySettings({ chat, update, about }: {
    chat: ChatPreferences
    update: (patch: Partial<ChatPreferences>) => void
    about: DescribeSetting
}) {
    const modes = effectiveVisibility(chat)
    const rules = chat.hideRules ?? []
    const [editing, setEditing] = useState<HideRule | 'new' | null>(null)
    const [confirm, setConfirm] = useState<HideRule | null>(null)
    const [query, setQuery] = useState('')
    const find = useRef<HTMLInputElement>(null)
    const search = rules.length > 8
    const shown = !search ? rules : rules.filter(rule => (rule.name + ' ' + rule.text).toLowerCase().includes(query.trim().toLowerCase()))
    useEffect(() => {
        if (!search || editing) return
        const focus = (event: KeyboardEvent) => {
            if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'f') return
            event.preventDefault()
            event.stopPropagation()
            find.current?.focus()
        }
        window.addEventListener('keydown', focus, true)
        return () => window.removeEventListener('keydown', focus, true)
    }, [search, editing])
    const replace = (rule: HideRule) => update({ hideRules: rules.map(item => item.id === rule.id ? rule : item) })
    return (
        <section className="rounded-lg border border-ds-line bg-black/20 p-4 text-ds-control text-ds-ink" data-testid="chat-setting-visibility">
            {about('Message visibility', 'Replies follow the message. Questions, approvals and work status stay visible.',
                'Dim fades messages. Hide folds them where you can show them again. Rules take priority, longest match first. Ties follow the list order.')}
            <div className="mt-1.5">
                {messageKinds.map(kind => {
                    const id = 'chat-setting-' + (kind === 'other' ? 'other-sessions' : kind)
                    return (
                        <div key={kind} data-testid={id} className="flex min-h-9 items-center justify-between gap-2 border-b border-ds-line">
                            <span>{names[kind]}</span>
                            <div role="radiogroup" aria-label={names[kind]} className="flex shrink-0 overflow-hidden rounded-md border border-white/15">
                                {(['show', 'dim', 'hide'] as const).map(mode => (
                                    <button type="button" key={mode} data-testid={id + '-' + mode} role="radio" aria-checked={modes[kind] === mode}
                                        className={'w-[53px] py-1 capitalize ' + (modes[kind] === mode ? 'bg-ds-primary text-white' : 'hover:bg-white/10')}
                                        onClick={() => update(visibilityPatch(chat, { [kind]: mode }))}>{mode}</button>
                                ))}
                            </div>
                        </div>
                    )
                })}
            </div>
            <div className="mb-1.5 mt-3 flex items-center justify-between gap-2">
                <div>
                    <h3 className="text-ds-label font-semibold">My rules</h3>
                    <p className="text-ds-ink-2">Hide or dim messages that match your text.</p>
                </div>
                <Button onClick={() => setEditing('new')}><Plus />Add rule</Button>
            </div>
            {search && <FindField ref={find} label="Find a rule" value={query} onChange={setQuery} matches={shown.length} total={rules.length} />}
            {shown.map(rule => (
                <div key={rule.id} className="flex min-h-[46px] items-center justify-between gap-2 border-t border-ds-line">
                    <div className={'min-w-0 ' + (rule.enabled ? '' : 'opacity-70')}>
                        <p className="truncate font-medium" title={rule.name}>{rule.name}</p>
                        <p className="truncate text-ds-ink-2" title={rule.text}>
                            {rule.action === 'hide' ? 'Hide' : 'Dim'} · {rule.match === 'startsWith' ? 'Starts with' : 'Contains'} <code>{rule.text}</code>
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        <SwitchControl aria-label={rule.name} checked={rule.enabled} onClick={() => replace({ ...rule, enabled: !rule.enabled })} />
                        <Button onClick={() => setEditing(rule)}>Edit</Button>
                        <Button variant="danger" confirming={confirm === rule} onBlur={() => setConfirm(null)} onClick={() => {
                            if (confirm !== rule) return setConfirm(rule)
                            update({ hideRules: rules.filter(item => item.id !== rule.id) })
                            setConfirm(null)
                        }}>{confirm === rule ? 'Delete?' : 'Delete'}</Button>
                    </div>
                </div>
            ))}
            {editing && <RuleDialog original={editing === 'new' ? undefined : editing} rules={rules} onClose={() => setEditing(null)} onSave={rule => {
                if (editing === 'new') update({ hideRules: [...rules, rule] })
                else replace(rule)
                return true
            }} />}
        </section>
    )
}
