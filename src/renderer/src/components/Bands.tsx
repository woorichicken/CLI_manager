import { EndedSessionsBand } from './EndedSessionsBand'
import { HostLoginEndedBand } from './HostLoginEndedBand'

/** Over the pages and the split panes, under menus and dialogs. */
const BANDS_Z_INDEX = 70

/** The main window's notices above its status bar, one over the other. */
export function Bands({ mainWindow, children }: { mainWindow: boolean; children: React.ReactNode }) {
    return (
        <div className="fixed left-1/2 -translate-x-1/2 bottom-10 w-[min(620px,calc(100vw-32px))] flex flex-col items-center gap-2 pointer-events-none [&>*]:pointer-events-auto" style={{ zIndex: BANDS_Z_INDEX }}>
            {children}
            {mainWindow && <HostLoginEndedBand />}
            {mainWindow && <EndedSessionsBand />}
        </div>
    )
}
