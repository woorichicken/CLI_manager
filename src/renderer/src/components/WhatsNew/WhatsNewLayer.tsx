import { useEffect, useState } from 'react'
import { unseenWhatsNew, whatsNewDue, type OnboardingState } from '../../../../shared/onboarding'
import { requestAppPageTab } from '../../hooks/usePluginTabs'
import { requestSettingsTab } from '../../utils/openSettings'
import { WhatsNewCard } from './WhatsNewCard'
import { WhatsNewTip } from './WhatsNewTip'
import { WHATS_NEW_IDS, whatsNewItemsById, type WhatsNewItem } from './whatsNewItems'

const TIP_DELAY_MS = 1500

interface WhatsNewLayerProps {
    onboarding: OnboardingState
    onOnboarding: (state: OnboardingState) => void
    screen: { sessionShown: boolean; firstRunOpen: boolean; checklistShown: boolean }
    /** the app tab in front (Map, Board, …), if any */
    activePageId: string | null
    /** Settings covers the window: the card waits behind it */
    settingsOpen: boolean
    keysFor: (item: WhatsNewItem) => string | null
}

/**
 * The What's new Tip and card. The batch is the items this person has not seen; it is stored as seen
 * when the Tip appears, so it comes once even if the Tip is closed unread.
 */
export function WhatsNewLayer({ onboarding, onOnboarding, screen, activePageId, settingsOpen, keysFor }: WhatsNewLayerProps) {
    const [batch, setBatch] = useState<WhatsNewItem[] | null>(null)
    const [tipOpen, setTipOpen] = useState(false)
    const [cardOpen, setCardOpen] = useState(false)
    const [index, setIndex] = useState(0)
    const [focusRequest, setFocusRequest] = useState(0)

    const due = batch === null && whatsNewDue(onboarding, WHATS_NEW_IDS, screen)
    useEffect(() => {
        if (!due) return
        const timer = window.setTimeout(() => {
            const items = whatsNewItemsById(unseenWhatsNew(onboarding, WHATS_NEW_IDS))
            if (items.length === 0) return
            setBatch(items)
            setIndex(0)
            setTipOpen(true)
            void window.api.onboardingWhatsNewSeen(items.map((item) => item.id)).then(onOnboarding).catch(() => {})
        }, TIP_DELAY_MS)
        return () => window.clearTimeout(timer)
    }, [due, onboarding, onOnboarding])

    const show = (item: WhatsNewItem): void => {
        if (item.place.kind === 'page') {
            requestAppPageTab(item.place.tabId, item.place.tabName)
            setFocusRequest((n) => n + 1)
        } else requestSettingsTab(item.place.tab)
    }
    const isShown = (item: WhatsNewItem): boolean => item.place.kind === 'page' && item.place.tabId === activePageId

    if (!batch) return null
    return (
        <>
            {tipOpen && (
                <WhatsNewTip
                    item={batch[0]}
                    count={batch.length}
                    onClose={() => setTipOpen(false)}
                    onShow={() => {
                        setTipOpen(false)
                        setCardOpen(true)
                        show(batch[0])
                    }}
                />
            )}
            {cardOpen && !settingsOpen && (
                <WhatsNewCard
                    items={batch}
                    index={index}
                    onIndex={setIndex}
                    onShow={show}
                    onClose={() => setCardOpen(false)}
                    isShown={isShown}
                    keysFor={keysFor}
                    focusRequest={focusRequest}
                />
            )}
        </>
    )
}
