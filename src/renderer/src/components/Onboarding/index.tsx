import { useState } from 'react'
import { IntroFilm } from './IntroFilm'
import { SetupWizard, type SetupWizardProps } from './SetupWizard'

export type { WizardResult } from './SetupWizard'

export function FirstRun(props: SetupWizardProps) {
    const [phase, setPhase] = useState<'film' | 'wizard'>('film')
    if (phase === 'film') return <IntroFilm onDone={() => setPhase('wizard')} />
    return <SetupWizard {...props} />
}
