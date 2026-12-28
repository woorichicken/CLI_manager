import React from 'react'
import { Button, Input } from '../ui'
import { FileText, Pencil } from 'lucide-react'
import { BOT_COMMAND_RULE, BOT_CONFIG_FILE, BOT_DEFAULT_COMMAND, isBotCommand, type BotCommandFixed, type BotDetails, type BotSaveResult } from '../../../../shared/bots'
import { ChangedBanner, isSaveKey } from './BotTextEditor'
import { useBotEdit } from './useBotEdit'

const FIXED_WHY: Record<BotCommandFixed, string> = {
    hidden: 'The command holds a hidden value — edit bot.json in an editor.',
    bad_config: 'bot.json is a link or not a JSON object in UTF-8 — fix it in an editor.'
}

/** What a wake starts (bot.json's command), read or edited in place. Empty puts back the default. */
export function BotCommandEditor({ botKey, details, offWhy, onSave, reread, onOpenInEditor }: {
    botKey: string
    details: BotDetails | null
    offWhy?: string
    onSave: (command: string, revision: string) => Promise<BotSaveResult>
    reread: () => Promise<void>
    onOpenInEditor?: () => void
}): React.ReactElement {
    const current = details?.commandRevision ? { text: details.commandFromConfig ? details.command : '', revision: details.commandRevision } : null
    const edit = useBotEdit(`${botKey}:command`, current, onSave, reread)
    const why = offWhy ?? (!details ? 'Not read yet.' : details.commandFixed ? FIXED_WHY[details.commandFixed] : !current ? 'This version of CLI Manager there does not take edits — update it.' : undefined)
    const typed = edit.text?.trim() ?? ''
    const bad = typed !== '' && !isBotCommand(typed)

    if (edit.text === null) {
        return (
            <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-5">
                    <span className="text-gray-300 font-mono min-w-0 break-words" data-bot-command>
                        {details ? `${details.command}${details.commandFromConfig ? '' : ' (default)'}` : '—'}
                    </span>
                    <span className="inline-flex" title={why ?? 'Change what a wake starts'}>
                        <Button className="-my-1.5" disabled={why !== undefined} onClick={edit.start} data-bot-edit="command"><Pencil size={11} /> Edit</Button>
                    </span>
                    {onOpenInEditor && (details?.commandFromConfig || details?.commandFixed) && (
                        <Button className="-my-1.5" onClick={onOpenInEditor} title={`Open ${BOT_CONFIG_FILE} in its default app`} data-bot-open-editor="command"><FileText size={11} /> Open {BOT_CONFIG_FILE}</Button>
                    )}
                </div>
                {edit.message && <p className={edit.message.bad ? 'text-amber-300' : 'text-gray-400'} role="status" data-bot-command-message>{edit.message.text}</p>}
            </div>
        )
    }
    const save = (): void => {
        if (!bad) void edit.save()
    }
    return (
        <div className="min-w-0 space-y-1.5" data-bot-command-editing>
            {edit.changed && <ChangedBanner file={BOT_CONFIG_FILE} edit={edit} />}
            <div className="flex flex-wrap items-center gap-2">
                <Input
                    value={edit.text}
                    onChange={(event) => edit.change(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && !isSaveKey(event))) return
                        event.preventDefault()
                        save()
                    }}
                    readOnly={edit.saving}
                    autoFocus
                    spellCheck={false}
                    placeholder={`${BOT_DEFAULT_COMMAND} (default)`}
                    aria-label="What a wake starts"
                    data-bot-edit-text="command"
                    className="flex-1 basis-28 font-mono"
                />
                <Button variant="primary" disabled={bad || edit.saving || edit.changed || !edit.dirty} onClick={save} data-bot-command-save>{edit.saving ? 'Saving…' : 'Save'}</Button>
                <Button disabled={edit.saving} onClick={edit.cancel} data-bot-command-cancel>Cancel</Button>
            </div>
            <p className={bad ? 'text-amber-300' : 'text-gray-500'} data-bot-command-rule>
                {bad ? BOT_COMMAND_RULE : 'Kept in bot.json and used from the next session this bot opens. Empty is the default.'}
            </p>
            {edit.message && <p className={edit.message.bad ? 'text-amber-300' : 'text-gray-400'} role="status" data-bot-command-message>{edit.message.text}</p>}
        </div>
    )
}
