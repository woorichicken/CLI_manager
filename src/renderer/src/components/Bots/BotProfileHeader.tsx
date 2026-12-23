import React, { useRef, useState } from 'react'
import { Bot, ImagePlus, Pencil } from 'lucide-react'
import { BOT_DISPLAY_NAME_MAX, BOT_PICTURE_SIZE, botTitle, cleanBotDisplayName, type BotProfileChange, type BotSaveResult } from '../../../../shared/bots'
import { useShownPicture, type BotFaceInfo } from '../../hooks/useBotFaces'
import { PICTURE_ACCEPT, readBotPictureFile } from '../../utils/templateLogo'
import { BotFace } from '../BotFace'

const FACE_PX = 48
const LINK = 'inline-flex items-center gap-1 text-[11px] text-gray-400 hover:text-white disabled:opacity-40 disabled:hover:text-gray-400 whitespace-nowrap'

/** The round slot a face stands in on the bot screen, whatever is in it. */
function FaceSlot({ children }: { children: React.ReactNode }): React.ReactElement {
    return (
        <span className="shrink-0 rounded-full bg-white/5 border border-white/10 flex items-center justify-center overflow-hidden" style={{ width: FACE_PX, height: FACE_PX }}>
            {children}
        </span>
    )
}

interface BotProfileHeaderProps {
    bot: BotFaceInfo
    awake: boolean
    /** beside the name: which Mac it lives on */
    mark?: React.ReactNode
    /** why it cannot be changed from here now */
    offWhy?: string
    onSave: (change: BotProfileChange) => Promise<BotSaveResult>
}

/**
 * Who the bot is on its screen: its picture, its shown name and — always — its real one, with the shown name and picture
 * edited in place. The real name is a folder and an address other things use, so it is only read here.
 */
export function BotProfileHeader({ bot, awake, mark, offWhy, onSave }: BotProfileHeaderProps): React.ReactElement {
    const picker = useRef<HTMLInputElement>(null)
    const [name, setName] = useState<string | null>(null)
    /** undefined: as it is · null: taken out · a data URL: picked, not saved yet */
    const [picture, setPicture] = useState<string | null | undefined>(undefined)
    const picked = useShownPicture(picture ?? undefined, true)
    const [saving, setSaving] = useState(false)
    const [problem, setProblem] = useState<string | null>(null)
    const icon = <Bot size={24} className={awake ? 'text-sky-300' : 'text-gray-500'} />

    if (name === null) {
        return (
            <div className="flex items-center gap-3 min-w-0">
                <FaceSlot><BotFace bot={bot} size={FACE_PX} moves awake={awake} fallback={icon} /></FaceSlot>
                <div className="min-w-0">
                    <h2 className="flex items-center gap-2 text-base font-semibold text-gray-100 min-w-0">
                        <span className="truncate" data-bot-detail-name>{botTitle(bot)}</span>
                        {mark}
                    </h2>
                    <p className="flex flex-wrap items-baseline gap-x-3 text-xs text-gray-500 mt-0.5">
                        <span title="Its real name: its folder, and what bot:<name>, clim and Autocron use. It does not change.">
                            Bot name <span className="font-mono text-gray-400" data-bot-real-name>{bot.name}</span>
                        </span>
                        <span title={offWhy ?? 'Change the name and picture it is shown by'}>
                            <button
                                type="button"
                                className={LINK}
                                disabled={offWhy !== undefined}
                                onClick={() => {
                                    setName(bot.displayName ?? '')
                                    setPicture(undefined)
                                    setProblem(null)
                                }}
                                data-bot-edit="profile"
                            >
                                <Pencil size={11} /> Name and picture
                            </button>
                        </span>
                    </p>
                </div>
            </div>
        )
    }

    const title = cleanBotDisplayName(name)
    const tooLong = Array.from(title).length > BOT_DISPLAY_NAME_MAX
    const change: BotProfileChange = {
        ...(title !== (bot.displayName ?? '') ? { displayName: title || null } : {}),
        ...(picture !== undefined ? { picture } : {})
    }
    const unchanged = Object.keys(change).length === 0
    const hasPicture = picture === undefined ? Boolean(bot.picture) : picture !== null

    const save = async (): Promise<void> => {
        if (tooLong || saving) return
        if (unchanged) return setName(null)
        setSaving(true)
        const saved = await onSave(change).catch((error: unknown): BotSaveResult => ({ ok: false, message: error instanceof Error ? error.message : String(error) }))
        setSaving(false)
        if (saved.ok) setName(null)
        else setProblem(saved.message)
    }
    const pick = async (file: File | undefined): Promise<void> => {
        if (!file) return
        const read = await readBotPictureFile(file, BOT_PICTURE_SIZE)
        setProblem(read.ok ? null : read.error)
        if (read.ok) setPicture(read.dataUrl)
    }

    return (
        <form
            className="flex items-start gap-3 min-w-0 flex-1"
            data-bot-profile-form
            onSubmit={(event) => {
                event.preventDefault()
                void save()
            }}
            onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                event.preventDefault()
                event.stopPropagation()
                setName(null)
            }}
        >
            <div className="flex flex-col items-center gap-1.5">
                <button type="button" onClick={() => picker.current?.click()} title="Choose a picture" aria-label="Choose a picture" className="rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-400/70" data-bot-picture-choose>
                    <FaceSlot>
                        {picked ? <img src={picked} alt="" className="w-full h-full object-cover" data-bot-picture-picked />
                            : picture === null ? <ImagePlus size={20} className="text-gray-400" />
                                : <BotFace bot={bot} size={FACE_PX} moves fallback={<ImagePlus size={20} className="text-gray-400" />} />}
                    </FaceSlot>
                </button>
                {hasPicture && <button type="button" className={LINK} onClick={() => setPicture(null)} data-bot-picture-remove>Remove</button>}
            </div>
            <input
                ref={picker}
                type="file"
                accept={PICTURE_ACCEPT}
                className="hidden"
                data-bot-picture-input
                onChange={(event) => {
                    void pick(event.target.files?.[0])
                    event.target.value = ''
                }}
            />
            <div className="min-w-0 flex-1 max-w-sm space-y-1.5">
                <input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={bot.name}
                    autoFocus
                    readOnly={saving}
                    aria-label="Shown name"
                    data-bot-display-name-input
                    className="w-full bg-black/40 border border-purple-400/40 rounded px-2 py-1 text-sm text-gray-100 focus:outline-none focus:border-purple-400/70"
                />
                <p className={`text-[11px] ${tooLong ? 'text-amber-300' : 'text-gray-500'}`}>
                    {tooLong ? `At most ${BOT_DISPLAY_NAME_MAX} characters.` : <>Only how it is shown. The bot name stays <span className="font-mono">{bot.name}</span>. Empty shows that.</>}
                </p>
                <div className="flex items-center gap-3">
                    <button type="submit" className="px-2 py-1 rounded bg-purple-500/80 hover:bg-purple-500 text-xs text-white disabled:opacity-40" disabled={tooLong || saving || unchanged} data-bot-profile-save>{saving ? 'Saving…' : 'Save'}</button>
                    <button type="button" className={LINK} disabled={saving} onClick={() => setName(null)} data-bot-profile-cancel>Cancel</button>
                </div>
                {problem && <p className="text-[11px] text-amber-300" role="alert" data-bot-profile-problem>{problem}</p>}
            </div>
        </form>
    )
}
