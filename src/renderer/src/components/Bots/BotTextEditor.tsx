import React from 'react'
import { FileText, Pencil } from 'lucide-react'
import { BOT_TEXT_FILES, BOT_TEXT_SHOWN_MAX, botLockedLines, type BotSaveResult, type BotTextFile, type BotTextFixed, type BotTextName } from '../../../../shared/bots'
import { hasPrimaryModifier, isMac } from '../../utils/platform'
import { useBotEdit, type BotEdit } from './useBotEdit'

const BUTTON = 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/10 text-xs text-gray-300 hover:text-white hover:border-white/25 disabled:opacity-40 disabled:hover:text-gray-300 disabled:hover:border-white/10 whitespace-nowrap'
const SAVE_BUTTON = 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-purple-500/80 hover:bg-purple-500 text-xs text-white disabled:opacity-40 whitespace-nowrap'
const SAVE_KEYS = isMac ? '⌘S' : 'Ctrl+S'

const FIXED_WHY: Record<BotTextFixed, string> = {
    too_long: `Longer than the ${BOT_TEXT_SHOWN_MAX.toLocaleString()} characters shown here — edit it in an editor.`,
    not_text: 'Not plain UTF-8 text — edit it in an editor.',
    line_ends: 'It mixes kinds of line ends — edit it in an editor.'
}

export function lineCount(text: string): number {
    if (text === '') return 0
    return text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
}

/** ⌘S by the key's place, so a Korean input source saves too. */
export function isSaveKey(event: React.KeyboardEvent): boolean {
    return hasPrimaryModifier(event.nativeEvent) && !event.shiftKey && !event.altKey && (event.code === 'KeyS' || event.key.toLowerCase() === 's')
}

/** The version changed under an edit: nothing was saved, and the person picks one. */
export function ChangedBanner({ file, edit }: { file: string; edit: BotEdit }): React.ReactElement {
    return (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded border border-amber-400/40 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-200" data-bot-edit-changed>
            <span className="flex-1 min-w-[180px]">{file} changed after you opened it. Your edit is not saved.</span>
            <span className="flex gap-1.5 shrink-0">
                <button type="button" className={BUTTON} disabled={edit.saving} onClick={edit.readAgain} title="Drop your edit and start from the file as it is now" data-bot-edit-read-again>Read again</button>
                <button type="button" className={BUTTON} disabled={!edit.canKeepMine} onClick={() => void edit.keepMine()} title="Save your edit over the newer version" data-bot-edit-keep-mine>Keep mine</button>
            </span>
        </div>
    )
}

interface BotTextEditorProps {
    botKey: string
    name: BotTextName
    file: BotTextFile | null
    /** Said in place of the text when there is none. */
    empty: string
    /** Editing is off for the whole bot (its Mac cannot take it). */
    offWhy?: string
    onSave: (text: string, revision: string) => Promise<BotSaveResult>
    reread: () => Promise<void>
    /** Opens the file in the default app; absent on another Mac, `editorWhy` says so. */
    onOpenInEditor?: () => void
    editorWhy?: string
    /** One line beside Save: what saving does besides. */
    saveNote?: string
    /** More buttons on the row (Undo last tidy-up). */
    children?: React.ReactNode
}

/** SOUL.md or MEMORY.md on the bot screen: read, or edited in place and saved. */
export function BotTextEditor({ botKey, name, file, empty, offWhy, onSave, reread, onOpenInEditor, editorWhy, saveNote, children }: BotTextEditorProps): React.ReactElement {
    const fileName = BOT_TEXT_FILES[name]
    const current = file?.revision ? { text: file.text, revision: file.revision } : null
    const edit = useBotEdit(`${botKey}:${name}`, current, onSave, reread)
    const why = offWhy ?? (!file ? empty : file.fixed ? FIXED_WHY[file.fixed] : !current ? 'This version of CLI Manager there does not take edits — update it.' : undefined)
    const editing = edit.text !== null
    const locked = botLockedLines(edit.text ?? file?.text ?? '').length
    const lines = lineCount(edit.text ?? file?.text ?? '')

    return (
        <div className="space-y-2" data-bot-file={name} data-editing={editing ? 'true' : undefined}>
            <div className="flex flex-wrap gap-1.5">
                {!editing && (
                    <span title={why ?? `Edit ${fileName} here`}>
                        <button type="button" className={BUTTON} disabled={why !== undefined} onClick={edit.start} data-bot-edit={name}>
                            <Pencil size={12} /> Edit
                        </button>
                    </span>
                )}
                <span title={onOpenInEditor ? `Open ${fileName} in its default app` : editorWhy}>
                    <button type="button" className={BUTTON} disabled={!onOpenInEditor || !file} onClick={onOpenInEditor} data-bot-open-editor={name}>
                        <FileText size={12} /> Open in editor
                    </button>
                </span>
                {children}
            </div>
            {editing && edit.changed && <ChangedBanner file={fileName} edit={edit} />}
            {editing ? (
                <>
                    <textarea
                        value={edit.text ?? ''}
                        onChange={(event) => edit.change(event.target.value)}
                        onKeyDown={(event) => {
                            if (!isSaveKey(event)) return
                            event.preventDefault()
                            void edit.save()
                        }}
                        readOnly={edit.saving}
                        autoFocus
                        spellCheck={false}
                        aria-label={`${fileName} of this bot`}
                        data-bot-edit-text={name}
                        className="block w-full h-72 min-h-[120px] resize-y rounded border border-purple-400/40 bg-black/40 p-2 text-[11.5px] leading-relaxed text-gray-200 font-mono focus:outline-none focus:border-purple-400/70"
                    />
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[11px] text-gray-500">
                        <button type="button" className={SAVE_BUTTON} disabled={edit.saving || edit.changed || edit.lockedTouched || !edit.dirty} onClick={() => void edit.save()} data-bot-edit-save>
                            {edit.saving ? 'Saving…' : `Save (${SAVE_KEYS})`}
                        </button>
                        <button type="button" className={BUTTON} disabled={edit.saving} onClick={edit.cancel} data-bot-edit-cancel>{edit.dirty ? 'Discard edit' : 'Close'}</button>
                        <span data-bot-edit-lines>{lines} line{lines === 1 ? '' : 's'}{edit.dirty ? ' · not saved' : ''}</span>
                        {saveNote && <span className="text-amber-300/90" data-bot-edit-note>{saveNote}</span>}
                    </div>
                </>
            ) : file ? (
                <pre data-bot-text={name} className="max-h-64 overflow-auto rounded border border-white/5 bg-black/30 p-2 text-[11.5px] leading-relaxed text-gray-300 whitespace-pre-wrap break-words font-mono">
                    {file.text || '(empty)'}
                </pre>
            ) : (
                <p className="text-xs text-gray-600">{empty}</p>
            )}
            {edit.lockedTouched && <p className="text-xs text-amber-300" role="alert" data-bot-edit-locked>A hidden line ([REDACTED …]) was changed or removed. Put it back as it was to save, or use Open in editor.</p>}
            {!edit.lockedTouched && locked > 0 && (
                <p className="text-[11px] text-gray-500" data-bot-locked-note>{locked} line{locked === 1 ? ' hides a secret and is' : 's hide secrets and are'} locked: left as shown, the original is kept.</p>
            )}
            {!editing && file?.truncated && <p className="text-[11px] text-gray-500">Only the start is shown.</p>}
            {edit.message && <p className={`text-xs ${edit.message.bad ? 'text-amber-300' : 'text-gray-400'}`} role="status" data-bot-edit-message>{edit.message.text}</p>}
        </div>
    )
}
