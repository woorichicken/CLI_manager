import { useState } from 'react'
import { Folder } from 'lucide-react'
import { GHOST_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON, StepFooter, StepTitle } from './wizardUi'

interface FolderStepProps {
    path: string | null
    onPath: (path: string) => void
    onBack: () => void
    onLater: () => void
    onNext: () => Promise<string | null>
}

export function FolderStep({ path, onPath, onBack, onLater, onNext }: FolderStepProps) {
    const [over, setOver] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)

    const choose = async (): Promise<void> => {
        const picked = await window.api.onboardingPickFolder()
        if (picked) {
            setError(null)
            onPath(picked)
        }
    }

    const next = async (): Promise<void> => {
        setSaving(true)
        const failure = await onNext()
        setSaving(false)
        setError(failure)
    }

    return (
        <>
            <StepTitle title="Pick a project folder" sub="Your agents open in this folder. You can add more from the sidebar later." />
            <div
                className={`flex h-[150px] flex-col items-center justify-center gap-2.5 rounded-xl border-[1.5px] border-dashed text-[13px] text-gray-400 ${over ? 'border-purple-400 bg-purple-400/5' : 'border-white/20'}`}
                onDragOver={(event) => {
                    event.preventDefault()
                    setOver(true)
                }}
                onDragLeave={() => setOver(false)}
                onDrop={(event) => {
                    event.preventDefault()
                    setOver(false)
                    const file = event.dataTransfer.files[0]
                    const dropped = file ? window.api.getFilePath(file) : ''
                    if (dropped) {
                        setError(null)
                        onPath(dropped)
                    }
                }}
                data-wizard-folder-drop
            >
                {path ? (
                    <span className="flex max-w-[90%] items-center gap-2 text-gray-100" data-wizard-folder-path>
                        <Folder size={15} className="shrink-0 text-purple-300" />
                        <span className="truncate text-left font-mono text-[12.5px] [direction:rtl]" title={path}><bdi dir="ltr">{path}</bdi></span>
                    </span>
                ) : (
                    <span>Drop a folder here</span>
                )}
                <button type="button" className={SECONDARY_BUTTON} onClick={() => void choose()} data-wizard-choose-folder>
                    {path ? 'Choose another…' : 'Choose folder…'}
                </button>
            </div>
            {error && <p className="mt-2 text-xs text-red-300" data-wizard-folder-error>{error}</p>}
            <StepFooter
                left={<button type="button" className={GHOST_BUTTON} onClick={onBack}>Back</button>}
                right={(
                    <>
                        <button type="button" className={GHOST_BUTTON} onClick={onLater} data-wizard-later>Do this later</button>
                        <button type="button" className={PRIMARY_BUTTON} disabled={!path || saving} onClick={() => void next()} data-wizard-next>Next</button>
                    </>
                )}
            />
        </>
    )
}
