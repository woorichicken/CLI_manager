import { useEffect, useRef, useState } from 'react'
import { Button, Switch } from './ui'
import type { ChatPreferences } from '../../../shared/conversation'
import { DICTATION_LOG_AUDIO_DAYS, DICTATION_LOG_TEXT_DAYS } from '../../../shared/dictation'

/** How long "Delete all" waits for the second click before it forgets the first. */
const CONFIRM_MS = 4000

interface Props {
    logOn: boolean
    audioOn: boolean
    update(patch: Partial<ChatPreferences>): void
}

/**
 * Settings › Chat › Keep dictation log (decision 0012, default off): what dictation heard
 * next to what was sent, on this Mac only, to make dictation better later. The folder and Delete all act
 * at once — they do not wait for Save. Main: src/main/DictationLog.ts.
 */
export function DictationLogSettings({ logOn, audioOn, update }: Props) {
    const [confirming, setConfirming] = useState(false)
    const [note, setNote] = useState<string | null>(null)
    const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(() => () => {
        if (confirmTimer.current) clearTimeout(confirmTimer.current)
    }, [])

    const openFolder = async (): Promise<void> => {
        const result = await window.api.openDictationLogFolder()
        setNote(result === 'opened' ? null : result === 'missing' ? 'Nothing kept yet.' : `Could not open the folder: ${result}`)
    }

    const deleteAll = async (): Promise<void> => {
        if (!confirming) {
            setConfirming(true)
            setNote(null)
            confirmTimer.current = setTimeout(() => setConfirming(false), CONFIRM_MS)
            return
        }
        if (confirmTimer.current) clearTimeout(confirmTimer.current)
        setConfirming(false)
        await window.api.deleteDictationLog()
        setNote('Deleted the dictation log.')
    }

    return (
        <div className="p-4 bg-black/20 border border-ds-line rounded-lg space-y-3" data-testid="chat-dictation-log-settings">
            <Switch
                label="Keep dictation log"
                description={`What it heard next to what you sent. This Mac only, ${DICTATION_LOG_TEXT_DAYS} days.`}
                more="To make dictation better later. Never in a feedback report, on a phone or through the Control API."
                checked={logOn}
                role="button"
                aria-pressed={logOn}
                aria-label="Keep dictation log"
                data-testid="chat-setting-dictation-log"
                onClick={() => update(logOn ? { dictationLog: false, dictationLogAudio: false } : { dictationLog: true })}
            />
            <div className={logOn ? undefined : 'opacity-60'}>
                <Switch
                    label="Also keep audio"
                    description={`Each dictation as a WAV file, kept ${DICTATION_LOG_AUDIO_DAYS} days.`}
                    more="Needs the log on."
                    checked={audioOn}
                    role="button"
                    aria-pressed={audioOn}
                    aria-label="Also keep audio"
                    data-testid="chat-setting-dictation-audio"
                    disabled={!logOn}
                    onClick={() => update({ dictationLogAudio: !audioOn })}
                />
            </div>
            <div className="flex items-center gap-2">
                <Button data-testid="chat-setting-dictation-open" onClick={() => void openFolder()}>
                    Open log folder
                </Button>
                <Button
                    variant="danger"
                    confirming={confirming}
                    data-testid="chat-setting-dictation-delete"
                    data-state={confirming ? 'confirm' : 'idle'}
                    onClick={() => void deleteAll()}
                >
                    {confirming ? 'Click again to delete all' : 'Delete all'}
                </Button>
                {note && (
                    <span className="text-ds-control text-ds-ink-2" data-testid="chat-setting-dictation-note">
                        {note}
                    </span>
                )}
            </div>
        </div>
    )
}
