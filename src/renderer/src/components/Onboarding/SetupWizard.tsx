import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check } from 'lucide-react'
import { isProjectFolder, unknownAgentCliStatuses, type AgentCli, type AgentCliStatuses } from '../../../../shared/gettingStarted'
import { AGENT_NAMES, defaultMainAgent } from '../../../../shared/onboarding'
import type { Workspace } from '../../../../shared/types'
import { useModalKeyboard } from '../../hooks/useModalKeyboard'
import { AgentStep } from './AgentStep'
import { FolderStep } from './FolderStep'
import { AiStep } from './AiStep'
import { PhoneStep } from './PhoneStep'

export interface WizardResult {
    mainAgent: AgentCli
    /** the person chose it (clicked a card or went on with it) — a bare «Skip setup» does not set the + menu's order */
    chosen: boolean
    agentFound: boolean
    skipped: boolean
    workspace: Workspace | null
}

export interface SetupWizardProps {
    workspaces: Workspace[]
    previousAgent?: AgentCli
    onFolderAdded: (workspace: Workspace, added: boolean) => void
    onTurnOnControlApi: () => Promise<void>
    controlApiError: string | null
    onControlApiRunning?: () => void
    onPhoneEnabled: (enabled: boolean) => void
    onDone: (result: WizardResult) => Promise<void>
}

type Step = 0 | 1 | 2 | 3
const FOLDER_STEP: Step = 1

const STEPS: { title: string; note: string }[] = [
    { title: 'Your main agent', note: "We'll set things up for it" },
    { title: 'Pick a project folder', note: 'Where your agents work' },
    { title: 'Connect an AI agent', note: 'Optional' },
    { title: 'Use it from your phone', note: 'Optional' }
]

function StepList({ step, notes }: { step: Step; notes: (string | null)[] }) {
    return (
        <ol className="space-y-4">
            {STEPS.map((entry, index) => {
                const done = index < step
                const current = index === step
                return (
                    <li key={entry.title} className={`flex items-start gap-2.5 text-[13px] ${current ? 'font-semibold text-gray-100' : done ? 'text-gray-400' : 'text-gray-500'}`} data-wizard-step={index + 1} data-state={current ? 'current' : done ? 'done' : 'todo'}>
                        <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-[1.5px] text-[11px] ${done
                            ? 'border-green-500 bg-green-500 text-[#04120a]'
                            : current ? 'border-purple-400 text-purple-200 ring-[3px] ring-purple-400/20' : 'border-gray-600'}`}>
                            {done ? <Check size={12} /> : index + 1}
                        </span>
                        <span className="min-w-0">
                            {entry.title}
                            <small className={`block truncate text-[11px] font-normal text-gray-500 ${done && index === FOLDER_STEP && notes[index] ? 'text-left [direction:rtl]' : ''}`}><bdi dir="ltr">{(done && notes[index]) || entry.note}</bdi></small>
                        </span>
                    </li>
                )
            })}
            <li className="flex items-center gap-2.5 text-[13px] text-gray-500">
                <span className="flex h-5 w-5 items-center justify-center">→</span>Open CLI Manager
            </li>
        </ol>
    )
}

export function SetupWizard({ workspaces, previousAgent, onFolderAdded, onTurnOnControlApi, controlApiError, onControlApiRunning, onPhoneEnabled, onDone }: SetupWizardProps) {
    const layerRef = useRef<HTMLDivElement>(null)
    const dialogRef = useRef<HTMLDivElement>(null)
    const [step, setStep] = useState<Step>(0)
    const [statuses, setStatuses] = useState<AgentCliStatuses>(unknownAgentCliStatuses())
    const [checked, setChecked] = useState(false)
    const [tools, setTools] = useState<{ git: boolean; gh: boolean } | null>(null)
    const [agent, setAgent] = useState<AgentCli>(previousAgent ?? 'claude')
    const picked = useRef(!!previousAgent)
    const [folderPath, setFolderPath] = useState<string | null>(() => workspaces.find(isProjectFolder)?.path ?? null)
    const [workspace, setWorkspace] = useState<Workspace | null>(null)
    const [aiNote, setAiNote] = useState<string | null>(null)
    const [finishing, setFinishing] = useState(false)
    const [busy, setBusy] = useState(false)

    useEffect(() => {
        let alive = true
        window.api.agentCliStatus().then((value) => {
            if (!alive) return
            setStatuses(value)
            setChecked(true)
            if (!picked.current) setAgent(defaultMainAgent(value))
        }).catch(() => { if (alive) setChecked(true) })
        window.api.checkTools().then((value) => { if (alive) setTools(value) }).catch(() => {})
        return () => { alive = false }
    }, [])

    const finish = async (skipped: boolean): Promise<void> => {
        if (finishing || busy) return
        setFinishing(true)
        try {
            await onDone({ mainAgent: agent, chosen: picked.current, agentFound: statuses[agent] !== 'missing', skipped, workspace: skipped ? null : workspace })
        } finally {
            setFinishing(false)
        }
    }

    useModalKeyboard(layerRef, dialogRef, true, {
        initialFocus: () => dialogRef.current?.querySelector<HTMLElement>('[data-wizard-next], [data-wizard-finish]') ?? null,
        onEscape: () => { if (step > 0 && !busy) setStep((step - 1) as Step) }
    })

    const addFolder = async (): Promise<string | null> => {
        if (!folderPath) return 'Choose a folder first.'
        const result = await window.api.onboardingAddFolder(folderPath)
        if (!result.success || !result.data) return result.error ?? 'Could not add that folder.'
        setWorkspace(result.data.workspace)
        onFolderAdded(result.data.workspace, result.data.added)
        setStep(2)
        return null
    }

    const notes = [AGENT_NAMES[agent], workspace?.path.replace(/^\/Users\/[^/]+/, '~') ?? null, aiNote, null]
    let body: ReactNode
    if (step === 0) {
        body = (
            <AgentStep
                statuses={statuses}
                checked={checked}
                tools={tools}
                selected={agent}
                onSelect={(next) => { picked.current = true; setAgent(next) }}
                onContinue={() => { picked.current = true; setStep(1) }}
                onSkipSetup={() => void finish(true)}
            />
        )
    } else if (step === 1) {
        body = <FolderStep path={folderPath} onPath={setFolderPath} onBack={() => setStep(0)} onLater={() => { setWorkspace(null); setStep(2) }} onNext={addFolder} />
    } else if (step === 2) {
        body = (
            <AiStep
                agent={agent}
                onTurnOnControlApi={onTurnOnControlApi}
                controlApiError={controlApiError}
                onControlApiRunning={onControlApiRunning}
                onBack={() => setStep(1)}
                onBusyChange={setBusy}
                onNext={() => {
                    void window.api.onboardingAiStatus(agent).then((status) => setAiNote(status.apiOn && status.skillPath ? 'Skill installed' : null))
                    setStep(3)
                }}
            />
        )
    } else {
        body = <PhoneStep onPhoneEnabled={onPhoneEnabled} onBack={() => setStep(2)} onFinish={() => void finish(false)} finishing={finishing} />
    }

    return (
        <div ref={layerRef} className="fixed inset-0 z-[65] flex items-center justify-center bg-black/45 p-6 backdrop-blur-md" data-setup-wizard>
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-label="Set up CLI Manager"
                tabIndex={-1}
                className="flex max-h-full min-h-[520px] w-[760px] max-w-full overflow-hidden rounded-2xl border border-white/10 bg-[#0c0c10] shadow-[0_30px_80px_rgba(0,0,0,0.6)] outline-none"
                data-wizard-current={step + 1}
            >
                <aside className="flex w-[230px] shrink-0 flex-col border-r border-white/[0.07] bg-white/[0.02] px-[18px] py-[22px]">
                    <h3 className="mb-[18px] text-[13px] font-semibold tracking-wide text-gray-400">SET UP · {step + 1} OF 4</h3>
                    <StepList step={step} notes={notes} />
                    {step > 0 && (
                        <button type="button" disabled={busy} className="mt-auto self-start rounded px-1 py-0.5 text-xs text-gray-500 hover:text-gray-300 disabled:opacity-40" onClick={() => void finish(true)} data-wizard-skip-setup>
                            Skip setup
                        </button>
                    )}
                </aside>
                <section className="flex min-w-0 flex-1 flex-col overflow-y-auto px-[30px] py-[26px]">{body}</section>
            </div>
        </div>
    )
}
