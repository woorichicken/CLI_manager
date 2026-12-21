import { LayoutGrid, List, Network, Share2 } from 'lucide-react'

export type PhoneTab = 'list' | 'tree' | 'board' | 'map'

const TABS: ReadonlyArray<{ tab: PhoneTab; label: string; testId: string; Icon: typeof List }> = [
    { tab: 'list', label: 'List', testId: 'phone-tab-list', Icon: List },
    { tab: 'tree', label: 'Tree', testId: 'phone-tab-tree', Icon: Network },
    { tab: 'board', label: 'Board', testId: 'phone-board-entry', Icon: LayoutGrid },
    { tab: 'map', label: 'Map', testId: 'phone-tab-map', Icon: Share2 }
]

export function PhoneTabBar({ active, treeOffered, waiting, onTab }: { active: PhoneTab | null; treeOffered: boolean; waiting: number; onTab: (tab: PhoneTab) => void }) {
    return (
        <nav className="phone-tabbar" aria-label="Views" data-testid="phone-tabbar">
            {TABS.map(({ tab, label, testId, Icon }) => (
                <button
                    key={tab}
                    type="button"
                    className="phone-tab"
                    data-testid={testId}
                    data-tab={tab}
                    aria-current={active === tab ? 'page' : undefined}
                    disabled={tab === 'tree' && !treeOffered}
                    title={tab === 'tree' && !treeOffered ? 'Turn on «Show Session Tree» on the Mac' : label}
                    onClick={() => onTab(tab)}
                >
                    <Icon size={20} aria-hidden="true" />
                    <span>{label}</span>
                    {tab === 'list' && waiting > 0 && (
                        <span className="phone-tab-badge" aria-label={`${waiting} waiting`}>
                            {waiting}
                        </span>
                    )}
                </button>
            ))}
        </nav>
    )
}
