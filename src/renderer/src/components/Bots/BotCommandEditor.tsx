import React from 'react'
import { FileText, Pencil } from 'lucide-react'
import { BOT_COMMAND_RULE, BOT_CONFIG_FILE, BOT_DEFAULT_COMMAND, isBotCommand, type BotCommandFixed, type BotDetails, type BotSaveResult } from '../../../../shared/bots'
import { ChangedBanner, isSaveKey } from './BotTextEditor'
import { useBotEdit } from './useBotEdit'

const LINK = 'inline-flex items-center gap-1 text-[11px] text-gray-400 hover:text-white disabled:opacity-40 disabled:hover:text-gray-400 whitespace-nowrap'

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
            <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="text-gray-300 font-mono min-w-0 break-words" data-bot-command>
                        {details ? `${details.command}${details.commandFromConfig ? '' : ' (default)'}` : '—'}
                    </span>
                    <span title={why ?? 'Change what a wake starts'}>
                        <button type="button" className={LINK} disabled={why !== undefined} onClick={edit.start} data-bot-edit="command"><Pencil size={11} /> Edit</button>
                    </span>
                    {onOpenInEditor && (details?.commandFromConfig || details?.commandFixed) && (
                        <button type="button" className={LINK} onClick={onOpenInEditor} title={`Open ${BOT_CONFIG_FILE} in its default app`} data-bot-open-editor="command"><FileText size={11} /> Open {BOT_CONFIG_FILE}</button>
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
                <input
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
                    className="flex-1 min-w-[160px] bg-black/40 border border-purple-400/40 rounded px-2 py-1 font-mono text-gray-200 focus:outline-none focus:border-purple-400/70"
                />
                <button type="button" className="px-2 py-1 rounded bg-purple-500/80 hover:bg-purple-500 text-white disabled:opacity-40" disabled={bad || edit.saving || edit.changed || !edit.dirty} onClick={save} data-bot-command-save>{edit.saving ? 'Saving…' : 'Save'}</button>
                <button type="button" className={LINK} disabled={edit.saving} onClick={edit.cancel} data-bot-command-cancel>Cancel</button>
            </div>
            <p className={bad ? 'text-amber-300' : 'text-gray-500'} data-bot-command-rule>
                {bad ? BOT_COMMAND_RULE : 'Kept in bot.json and used from the next session this bot opens. Empty is the default.'}
            </p>
            {edit.message && <p className={edit.message.bad ? 'text-amber-300' : 'text-gray-400'} role="status" data-bot-command-message>{edit.message.text}</p>}
        </div>
    )
}
