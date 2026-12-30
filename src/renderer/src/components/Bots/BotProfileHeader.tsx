import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, Input } from '../ui'
import { Bot, ImagePlus, Pencil, Plus } from 'lucide-react'
import { BOT_DISPLAY_NAME_MAX, BOT_PICTURE_SIZE, botTitle, cleanBotDisplayName, type BotProfileChange, type BotSaveResult } from '../../../../shared/bots'
import { useShownPicture, type BotFaceInfo } from '../../hooks/useBotFaces'
import { PICTURE_ACCEPT, readBotPictureFile } from '../../utils/templateLogo'
import { BotFace } from '../BotFace'

const FACE_PX = 48
const PICTURE_SAVING_DELAY_MS = 300

/** The round slot a face stands in on the bot screen, whatever is in it. */
function FaceSlot({ children }: { children: React.ReactNode }): React.ReactElement {
    return (
        <span className="shrink-0 rounded-full bg-white/5 border border-white/10 flex items-center justify-center overflow-hidden" style={{ width: FACE_PX, height: FACE_PX }}>
            {children}
        </span>
    )
}

function PictureSaving(): React.ReactElement | null {
    const [visible, setVisible] = useState(false)
    useEffect(() => {
        const timer = window.setTimeout(() => setVisible(true), PICTURE_SAVING_DELAY_MS)
        return () => window.clearTimeout(timer)
    }, [])
    return visible ? <p className="mt-2 text-ds-meta text-gray-400" role="status">Saving…</p> : null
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
    const chooseButton = useRef<HTMLButtonElement>(null)
    const restoreFocus = useRef(false)
    const picker = useRef<HTMLInputElement>(null)
    const [name, setName] = useState<string | null>(null)
    /** undefined: as it is · null: taken out · a data URL: picked, not saved yet */
    const [picture, setPicture] = useState<string | null | undefined>(undefined)
    const picked = useShownPicture(picture ?? undefined, true)
    const [savingKind, setSavingKind] = useState<'picture' | 'profile' | null>(null)
    const saving = savingKind !== null
    const [problem, setProblem] = useState<string | null>(null)
    const icon = <Bot size={24} className={awake ? 'text-sky-300' : 'text-gray-500'} />

    const close = () => {
        setName(null)
        setProblem(null)
    }
    const saveProfile = async (change: BotProfileChange): Promise<void> => {
        try {
            const saved = await onSave(change)
            if (saved.ok) close()
            else setProblem(saved.message)
        } catch (error) {
            setProblem(error instanceof Error ? error.message : String(error))
        } finally {
            setSavingKind(null)
        }
    }
    const direct = name === null
    const disabled = saving || (direct && offWhy !== undefined)

    useLayoutEffect(() => {
        const button = chooseButton.current
        if (!direct || !button) return
        const doc = button.ownerDocument
        if (!saving) {
            if (restoreFocus.current && doc.activeElement === doc.body) button.focus({ preventScroll: true })
            restoreFocus.current = false
            return
        }

        restoreFocus.current = doc.activeElement === button || doc.activeElement === doc.body
        const cancel = () => { restoreFocus.current = false }
        doc.addEventListener('pointerdown', cancel, true)
        doc.addEventListener('focusin', cancel, true)
        return () => {
            doc.removeEventListener('pointerdown', cancel, true)
            doc.removeEventListener('focusin', cancel, true)
        }
    }, [direct, saving])

    const pick = async (file: File | undefined): Promise<void> => {
        if (!file || saving) return
        if (direct && offWhy !== undefined) {
            setProblem(offWhy)
            return
        }
        setProblem(null)
        if (direct) setSavingKind('picture')
        const read = await readBotPictureFile(file, BOT_PICTURE_SIZE)
        if (!read.ok) {
            setProblem(read.error)
            if (direct) setSavingKind(null)
        } else if (direct) {
            await saveProfile({ picture: read.dataUrl })
        } else {
            setPicture(read.dataUrl)
        }
    }

    const empty = <ImagePlus size={20} className="text-gray-400" />
    let face = <BotFace bot={bot} size={FACE_PX} moves awake={direct ? awake : true} fallback={direct ? icon : empty} />
    if (!direct && picked) face = <img src={picked} alt="" className="w-full h-full object-cover" data-bot-picture-picked />
    else if (!direct && picture === null) face = empty

    const pictureButton = (
        <span className="inline-flex shrink-0" title={direct ? offWhy : undefined}>
            <button
                ref={chooseButton}
                type="button"
                onClick={() => picker.current?.click()}
                title={direct && offWhy !== undefined ? offWhy : 'Choose a picture'}
                aria-label="Choose a picture"
                disabled={disabled}
                className="group/picture relative rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-ds-focus"
                data-bot-picture-choose
            >
                <FaceSlot>
                    {face}
                </FaceSlot>
                {direct && !disabled && !bot.picture && (
                    <span className="absolute bottom-0 right-0 rounded-full">
                        <span aria-hidden="true" data-bot-picture-badge className="flex size-4 items-center justify-center rounded-full border border-ds-line bg-ds-fill text-ds-ink ring-2 ring-ds-page group-hover/picture:invisible group-focus-visible/picture:invisible">
                            <Plus size={12} strokeWidth={2.5} />
                        </span>
                    </span>
                )}
                {direct && !disabled && (
                    <span aria-hidden="true" data-bot-picture-overlay className="pointer-events-none invisible absolute inset-0 flex items-center justify-center rounded-full bg-black/60 text-white group-hover/picture:visible group-focus-visible/picture:visible">
                        <Plus size={22} />
                    </span>
                )}
            </button>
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
        </span>
    )

    if (direct) {
        return (
            <div className="flex items-center gap-3 min-w-0">
                {pictureButton}
                <div className="min-w-0">
                    <h2 className="flex items-center gap-2 text-ds-detail-title font-semibold text-gray-100 min-w-0">
                        <span className="truncate" data-bot-detail-name>{botTitle(bot)}</span>
                        {mark}
                    </h2>
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-3 text-ds-control text-gray-500 mt-2">
                        <span className="min-w-0 break-all" title="Its real name: its folder, and what bot:<name>, clim and Autocron use. It does not change.">
                            Bot name <span className="font-mono text-gray-400" data-bot-real-name>{bot.name}</span>
                        </span>
                        <span className="inline-flex" title={offWhy ?? 'Change the name and picture it is shown by'} data-bot-profile-edit-row>
                            <Button
                                className="-my-1.5"
                                disabled={disabled}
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
                    {savingKind === 'picture' && <PictureSaving />}
                    {problem && <p className="mt-2 break-words text-ds-meta text-amber-300" role="alert" data-bot-profile-problem>{problem}</p>}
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
        if (unchanged) return close()
        setSavingKind('profile')
        await saveProfile(change)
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
                close()
            }}
        >
            <div className="flex flex-col items-center gap-3">
                {pictureButton}
                {hasPicture && <Button className="-my-1.5" onClick={() => setPicture(null)} data-bot-picture-remove>Remove</Button>}
            </div>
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
                    <Button disabled={saving} onClick={close} data-bot-profile-cancel>Cancel</Button>
                </div>
                {problem && <p className="text-ds-meta text-amber-300" role="alert" data-bot-profile-problem>{problem}</p>}
            </div>
        </form>
    )
}
