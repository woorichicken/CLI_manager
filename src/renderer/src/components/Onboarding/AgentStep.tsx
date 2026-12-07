import { Check } from 'lucide-react'
import { AGENT_CLIS, type AgentCli, type AgentCliStatuses } from '../../../../shared/gettingStarted'
import { AGENT_NAMES } from '../../../../shared/onboarding'
import { AgentLogo } from '../Sidebar/AgentLogo'
import { GHOST_BUTTON, PRIMARY_BUTTON, StepFooter, StepTitle } from './wizardUi'

const MONO_MARK: ReadonlySet<AgentCli> = new Set<AgentCli>(['codex', 'agy', 'opencode'])

function statusText(status: AgentCliStatuses[AgentCli], checked: boolean, command: string): string {
    if (!checked) return 'Checking…'
    if (status === 'installed') return 'Installed'
    if (status === 'missing') return `\`${command}\` not found in your shell`
    return 'Could not check'
}

const COMMANDS: Record<AgentCli, string> = { claude: 'claude', codex: 'codex', agy: 'agy', opencode: 'opencode' }

interface AgentStepProps {
    statuses: AgentCliStatuses
    checked: boolean
    tools: { git: boolean; gh: boolean } | null
    selected: AgentCli
    onSelect: (agent: AgentCli) => void
    onContinue: () => void
    onSkipSetup: () => void
}

export function AgentStep({ statuses, checked, tools, selected, onSelect, onContinue, onSkipSetup }: AgentStepProps) {
    return (
        <>
            <StepTitle
                title="Which agent do you use most?"
                sub="It goes first in the + menu and gets the setup in step 3. You can still run the others."
            />
            <div className="mb-3.5 grid grid-cols-2 gap-2.5" role="radiogroup" aria-label="Main agent">
                {AGENT_CLIS.map((agent) => {
                    const on = agent === selected
                    const missing = statuses[agent] === 'missing'
                    return (
                        <button
                            key={agent}
                            type="button"
                            role="radio"
                            aria-checked={on}
                            onClick={() => onSelect(agent)}
                            onDoubleClick={onContinue}
                            className={`relative rounded-xl border p-3 text-left text-[13.5px] text-gray-100 transition-colors ${on
                                ? 'border-purple-400 bg-purple-400/10 ring-[3px] ring-purple-400/15'
                                : 'border-white/10 bg-white/[0.03] hover:bg-white/[0.06]'} ${missing && !on ? 'opacity-60' : ''}`}
                            data-wizard-agent={agent}
                            data-cli-status={statuses[agent]}
                        >
                            <span className="flex items-center gap-2">
                                <AgentLogo agent={agent} size={18} className={MONO_MARK.has(agent) ? 'text-gray-100' : ''} />
                                {AGENT_NAMES[agent]}
                            </span>
                            <span className={`mt-1.5 block text-[11.5px] ${missing ? 'text-amber-300/80' : 'text-gray-400'}`}>
                                {statuses[agent] === 'installed' && <Check size={11} className="mr-1 inline text-green-400" />}
                                {statusText(statuses[agent], checked, COMMANDS[agent])}
                            </span>
                            {on && <Check size={14} className="absolute right-2.5 top-2.5 text-purple-300" />}
                        </button>
                    )
                })}
            </div>
            {tools && (
                <p className="text-xs text-gray-400" data-wizard-tools>
                    Also checked: <b className="font-medium text-gray-300">Git {tools.git ? '✓' : '— not found'}</b> · <b className="font-medium text-gray-300">GitHub CLI {tools.gh ? '✓' : '— not found'}</b> — for the Git panel and pull requests
                </p>
            )}
            <StepFooter
                left={<button type="button" className={GHOST_BUTTON} onClick={onSkipSetup} data-wizard-skip-setup>Skip setup</button>}
                right={<button type="button" className={PRIMARY_BUTTON} onClick={onContinue} data-wizard-next>Continue with {AGENT_NAMES[selected]}</button>}
            />
        </>
    )
}
