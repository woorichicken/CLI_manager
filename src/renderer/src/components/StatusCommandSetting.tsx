import { Field, Input } from './ui'

interface StatusCommandSettingProps {
    command: string | undefined
    onChange: (command: string | undefined) => void
    actionCommand: string | undefined
    onActionChange: (command: string | undefined) => void
}

/**
 * Settings › General › Status command. Whatever is typed here runs in the login shell each time the
 * System Monitor opens, so it is spelled out next to the field. Empty hides the Queues section.
 * The action command is separate and off by default: without it every queue stays read only (decision 0014).
 */
export function StatusCommandSetting({ command, onChange, actionCommand, onActionChange }: StatusCommandSettingProps) {
    return (
        <div className="mt-6 pt-6 border-t border-ds-line" data-setting="status-command">
            <h3 className="text-sm font-semibold text-white mb-1">Status Command</h3>
            <p className="text-xs text-gray-400 mb-3">
                Show your machine's work queues and locks in the System Monitor. The command runs in your login
                shell each time the monitor opens (never in the background) and must print a status report as
                JSON — <code className="text-gray-300">{'{ "version": 1, "sources": [...] }'}</code>. Leave it empty to hide the section.
            </p>
            <Input
                id="settings-status-command"
                aria-label="Status Command"
                type="text"
                value={command ?? ''}
                onChange={e => onChange(e.target.value.trim() ? e.target.value : undefined)}
                placeholder="queues status --json"
                spellCheck={false}
                className="font-mono placeholder-gray-600"
            />
            <div className="mt-3">
                <Field label="Action command (optional)" htmlFor="settings-status-action-command">
                    <Input
                        id="settings-status-action-command"
                        type="text"
                        value={actionCommand ?? ''}
                        onChange={e => onActionChange(e.target.value.trim() ? e.target.value : undefined)}
                        placeholder="queues act"
                        spellCheck={false}
                        className="font-mono placeholder-gray-600"
                        data-status-action-command
                    />
                    <p className="text-ds-control text-ds-ink-2 mt-1" data-setting="status-action-command">
                        Lets the Control API (<code className="text-ds-ink">POST /v1/queues/…</code>) act
                        on a queue row — only on rows whose report offers that action right now. The queue, row and action
                        names are added as three separate arguments. Leave it empty to keep every queue read only.
                    </p>
                </Field>
            </div>
        </div>
    )
}
