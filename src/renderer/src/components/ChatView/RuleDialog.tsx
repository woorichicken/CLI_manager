import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { validRule, type HideRule } from '../../../../shared/chatVisibility'
import { useModalKeyboard } from '../../hooks/useModalKeyboard'
import { Button, Dialog, DialogActions, Field, Input, Select } from '../ui'

interface RuleDialogProps {
    rules: HideRule[]
    original?: HideRule
    message?: string
    onClose: () => void
    onSave: (rule: HideRule) => boolean | Promise<boolean>
}

export function RuleDialog({ rules, original, message, onClose, onSave }: RuleDialogProps) {
    const layer = useRef<HTMLDivElement>(null)
    const dialog = useRef<HTMLDivElement>(null)
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState(false)
    const [rule, setRule] = useState<HideRule>(() => original ?? {
        id: crypto.randomUUID(), enabled: true, action: 'hide', match: 'startsWith', name: '',
        text: message?.match(/^\[[^\]\r\n]{1,78}\]/)?.[0] ?? message?.split(/[\r\n]/)[0].slice(0, 48) ?? ''
    })
    const title = original ? 'Edit rule' : message ? 'Hide messages like this' : 'Add rule'
    const candidate = { ...rule, name: rule.name.trim() }
    const problem = original && JSON.stringify(rules.find(item => item.id === original.id)) !== JSON.stringify(original)
        ? 'This rule changed. Close and reopen it to edit.'
        : !original && rules.length >= 100 ? 'Remove a rule first. You can keep up to 100.'
        : rules.some(item => item.id !== rule.id && item.match === rule.match && item.text === rule.text)
            ? 'A rule already matches this text. Edit it in Settings › Chat.' : ''
    const canSave = !busy && !problem && validRule(candidate)
    useModalKeyboard(layer, dialog, true, { initialFocus: () => dialog.current?.querySelector('input') ?? null, onEscape: onClose })
    return createPortal(
        <Dialog title={title} role="dialog" aria-modal="true" aria-label={title} layer={{ ref: layer, style: { zIndex: 10000 } }} ref={dialog}
            onKeyDown={event => {
                if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault()
                if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    event.stopPropagation()
                    onClose()
                }
            }}>
            <form onSubmit={async event => {
                event.preventDefault()
                event.stopPropagation()
                if (!canSave) return
                setBusy(true)
                const saved = await Promise.resolve().then(() => onSave(candidate)).catch(() => false)
                if (saved) return onClose()
                setBusy(false)
                setFailed(true)
            }}>
                <div className="space-y-3">
                    <p className="text-ds-ink-2">Applies to matching messages and their replies in all chats on this Mac and connected phones.</p>
                    <Field label="Rule name" htmlFor="chat-rule-name">
                        <Input id="chat-rule-name" maxLength={80} value={rule.name} onChange={e => setRule({ ...rule, name: e.target.value })} />
                    </Field>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label="Match" htmlFor="chat-rule-match">
                            <Select id="chat-rule-match" value={rule.match} onChange={e => setRule({ ...rule, match: e.target.value as HideRule['match'] })}>
                                <option value="startsWith">Starts with</option>
                                <option value="contains">Contains</option>
                            </Select>
                        </Field>
                        <Field label="Action" htmlFor="chat-rule-action">
                            <Select id="chat-rule-action" value={rule.action} onChange={e => setRule({ ...rule, action: e.target.value as HideRule['action'] })}>
                                <option value="hide">Hide</option>
                                <option value="dim">Dim</option>
                            </Select>
                        </Field>
                    </div>
                    <Field label="Text (case-sensitive)" htmlFor="chat-rule-text">
                        <Input id="chat-rule-text" maxLength={256} value={rule.text} onChange={e => setRule({ ...rule, text: e.target.value })} />
                    </Field>
                    <p className="text-ds-ink-2">Only save text you can share with the settings API and connected phones.</p>
                    {(problem || failed) && <p role="alert" className="text-ds-danger">{problem || 'Could not save this rule. Check Settings › Chat.'}</p>}
                </div>
                <DialogActions>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button type="submit" variant="primary" disabled={!canSave}>Save rule</Button>
                </DialogActions>
            </form>
        </Dialog>, document.body
    )
}
