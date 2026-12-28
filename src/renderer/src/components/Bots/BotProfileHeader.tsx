import React, { useRef, useState } from 'react'
import { Button, Input } from '../ui'
import { Bot, ImagePlus, Pencil } from 'lucide-react'
import { BOT_DISPLAY_NAME_MAX, BOT_PICTURE_SIZE, botTitle, cleanBotDisplayName, type BotProfileChange, type BotSaveResult } from '../../../../shared/bots'
import { useShownPicture, type BotFaceInfo } from '../../hooks/useBotFaces'
import { PICTURE_ACCEPT, readBotPictureFile } from '../../utils/templateLogo'
import { BotFace } from '../BotFace'

const FACE_PX = 48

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
                    <h2 className="flex items-center gap-2 text-ds-detail-title font-semibold text-gray-100 min-w-0">
                        <span className="truncate" data-bot-detail-name>{botTitle(bot)}</span>
                        {mark}
                    </h2>
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-3 text-ds-control text-gray-500 mt-2">
                        <span className="min-w-0 break-all" title="Its real name: its folder, and what bot:<name>, clim and Autocron use. It does not change.">
                            Bot name <span className="font-mono text-gray-400" data-bot-real-name>{bot.name}</span>
                        </span>
                        <span className="inline-flex" title={offWhy ?? 'Change the name and picture it is shown by'}>
                            <Button
                                className="-my-1.5"
                                disabled={offWhy !== undefined}
                                onClick={() => {
                                    setName(bot.displayName ?? '')
                                    setPicture(undefined)
                                    setProblem(null)
                                }}
                                data-bot-edit="profile"
                            >
                                <Pencil size={11} /> Name and picture
                            </Button>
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
            <div className="flex flex-col items-center gap-3">
                <button type="button" onClick={() => picker.current?.click()} title="Choose a picture" aria-label="Choose a picture" className="rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-400/70" data-bot-picture-choose>
                    <FaceSlot>
                        {picked ? <img src={picked} alt="" className="w-full h-full object-cover" data-bot-picture-picked />
                            : picture === null ? <ImagePlus size={20} className="text-gray-400" />
                                : <BotFace bot={bot} size={FACE_PX} moves fallback={<ImagePlus size={20} className="text-gray-400" />} />}
                    </FaceSlot>
                </button>
                {hasPicture && <Button className="-my-1.5" onClick={() => setPicture(null)} data-bot-picture-remove>Remove</Button>}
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
                <Input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={bot.name}
                    autoFocus
                    readOnly={saving}
                    aria-label="Shown name"
                    data-bot-display-name-input
                />
                <p className={`text-ds-meta break-words ${tooLong ? 'text-amber-300' : 'text-gray-500'}`}>
                    {tooLong ? `At most ${BOT_DISPLAY_NAME_MAX} characters.` : <>Only how it is shown. The bot name stays <span className="font-mono">{bot.name}</span>. Empty shows that.</>}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                    <Button type="submit" variant="primary" disabled={tooLong || saving || unchanged} data-bot-profile-save>{saving ? 'Saving…' : 'Save'}</Button>
                    <Button disabled={saving} onClick={() => setName(null)} data-bot-profile-cancel>Cancel</Button>
                </div>
                {problem && <p className="text-ds-meta text-amber-300" role="alert" data-bot-profile-problem>{problem}</p>}
            </div>
        </form>
    )
}
