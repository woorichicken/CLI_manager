import { Check, X, ArrowRight } from 'lucide-react'
import { gettingStartedReplayedDone, stepsOf, type GettingStartedState, type GettingStartedStep } from '../../../../shared/gettingStarted'
import { requestSettingsTab } from '../../utils/openSettings'

const STEP_TEXT: Record<GettingStartedStep, { title: string; hint: string }> = {
    folder: {
        title: 'Add a project folder',
        hint: 'Sidebar header › + (Add Workspace), then pick the folder you work in.'
    },
    agent: {
        title: 'Start Claude Code or Codex',
        hint: 'Click + on the folder row › Claude Code or Codex.'
    },
    chat: {
        title: 'Send your first message',
        hint: 'Type a request to the agent and press Enter — in Terminal or Chat.'
    },
    ai: {
        title: 'Connect an AI agent',
        hint: 'Let Claude Code or Codex open and drive sessions here: turn on the AI Control API and install the skill.'
    }
}

interface GettingStartedCardProps {
    state: GettingStartedState
    /** 'full' on the empty main pane; 'compact' at the sidebar's foot once a session is open */
    variant: 'full' | 'compact'
    onDismiss: () => void
    /** the folder step's link opens the same picker as the sidebar's + */
    onAddFolder?: () => void
}

const LINK = 'inline-flex items-center gap-1 text-[11px] text-blue-300 hover:text-blue-200 hover:underline'

/** The «Connect an AI agent» step: where it stands, and a link to the place that does it (Settings › Agents). */
function ConnectAiLink({ state }: { state: GettingStartedState }) {
    const apiOn = state.ai?.apiOn === true
    const skillFound = state.ai?.skillFound === true
    return (
        <div className="mt-1 space-y-0.5" data-getting-started-ai>
            <div className="text-[10px] text-gray-500 leading-snug" data-getting-started-ai-status>
                AI Control API {apiOn ? 'on' : 'off'} · skill {skillFound ? 'installed' : 'not installed'}
            </div>
            <button type="button" onClick={() => requestSettingsTab('agents')} className={LINK} data-getting-started-open-agents>
                Open Settings › Agents <ArrowRight size={11} />
            </button>
        </div>
    )
}

/**
 * First-run checklist (fb-1120b). Every tick comes from main, from what actually happened — the
 * card has no buttons that tick a step (its links open the folder picker and Settings › Agents; the
 * tick still waits for the result). ✕ hides it for good; Settings › General › Onboarding
 * brings it back.
 */
export function GettingStartedCard({ state, variant, onDismiss, onAddFolder }: GettingStartedCardProps) {
    const steps = stepsOf(state)
    const doneCount = steps.filter((step) => state.done[step]).length
    const next = steps.find((step) => !state.done[step])
    const allDoneBefore = gettingStartedReplayedDone(state)
    const doneNote = (
        <div className="text-[11px] text-gray-300 leading-snug" data-getting-started-all-done>
            You've already done all {steps.length === 4 ? 'four' : 'three'} steps — nothing to set up again. Close this with ✕.
        </div>
    )
    const header = (
        <div className="flex items-center gap-2">
            <span className={`font-semibold text-white ${variant === 'full' ? 'text-sm' : 'text-xs'}`}>Getting started</span>
            <span className="text-[11px] text-gray-400 tabular-nums" data-getting-started-count>{doneCount}/{steps.length}</span>
            <button
                type="button"
                onClick={onDismiss}
                className="ml-auto p-0.5 rounded text-gray-500 hover:text-white hover:bg-white/10"
                title="Hide the checklist (Settings › General › Onboarding shows it again)"
                aria-label="Hide the checklist"
                data-getting-started-dismiss
            >
                <X size={variant === 'full' ? 14 : 12} />
            </button>
        </div>
    )
    const bar = (
        <div className="h-1 rounded bg-white/10 overflow-hidden">
            <div className="h-full bg-blue-400/80 transition-all" style={{ width: `${(doneCount / steps.length) * 100}%` }} />
        </div>
    )

    if (variant === 'compact') {
        return (
            <div className="mx-2 mb-2 p-2.5 rounded-lg border border-blue-500/25 bg-blue-500/10 space-y-1.5" data-getting-started="compact">
                {header}
                {bar}
                {allDoneBefore && doneNote}
                {next && (
                    <div className="text-[11px] leading-snug" data-getting-started-next={next}>
                        <div className="text-gray-200">{STEP_TEXT[next].title}</div>
                        <div className="text-gray-400">{STEP_TEXT[next].hint}</div>
                        {next === 'ai' && <ConnectAiLink state={state} />}
                    </div>
                )}
            </div>
        )
    }

    return (
        <div className="w-[360px] max-w-[calc(100%-32px)] p-4 rounded-xl border border-white/10 bg-white/[0.04] space-y-3 text-left" data-getting-started="full">
            {header}
            {bar}
            {allDoneBefore && doneNote}
            <ol className="space-y-2.5">
                {steps.map((step) => {
                    const done = !!state.done[step]
                    const already = state.alreadyDone.includes(step)
                    return (
                        <li key={step} className="flex gap-2.5" data-getting-started-step={step} data-done={done ? 'true' : 'false'}>
                            <span className={`mt-0.5 w-4 h-4 shrink-0 rounded-full flex items-center justify-center border ${done ? 'bg-green-500/80 border-green-500/80 text-white' : 'border-gray-500'}`}>
                                {done && <Check size={10} strokeWidth={3} />}
                            </span>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                    <span className={`text-xs ${done ? 'text-gray-500 line-through' : 'text-gray-100'}`}>{STEP_TEXT[step].title}</span>
                                    {already && (
                                        <span className="text-[10px] text-green-300/80" data-getting-started-already>Already done</span>
                                    )}
                                </div>
                                {!done && <div className="text-[11px] text-gray-400 leading-snug">{STEP_TEXT[step].hint}</div>}
                                {!done && step === 'folder' && onAddFolder && (
                                    <button
                                        type="button"
                                        onClick={onAddFolder}
                                        className={`mt-1 ${LINK}`}
                                        data-getting-started-add-folder
                                    >
                                        Add folder… <ArrowRight size={11} />
                                    </button>
                                )}
                                {!done && step === 'ai' && <ConnectAiLink state={state} />}
                            </div>
                        </li>
                    )
                })}
            </ol>
        </div>
    )
}
