import React from 'react'
import ReactDOM from 'react-dom/client'
import '../assets/index.css'
import './phone-theme.css'
import './phone-chat.css'
import './phone.css'
import { PhoneApp } from './PhoneApp'
import { registerWorker } from './push'
import { installViewportFix } from './viewport'
import { clearFallbackHop } from './macFallback'
import { applyPhoneTheme } from './phoneTheme'

// The phone page (Settings › Phone): served by the Mac's phone server, never loaded in Electron.
applyPhoneTheme()
installViewportFix()
void registerWorker()
clearFallbackHop()

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
        <PhoneApp />
    </React.StrictMode>
)
