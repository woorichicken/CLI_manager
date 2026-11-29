import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { LoopDashboard } from './components/LoopDashboard/index'
import { FeedbackGate } from './components/Feedback/FeedbackGate'
import { PluginWindow } from './components/Plugins/PluginWindow'
import './assets/index.css'

// Determine rendering mode from URL query string.
// ?mode=loop  → Loop Dashboard window
// ?mode=plugin&plugin=<id>&title=<t> → a plugin's panel in its own window (decision 0016)
// ?mode=fullscreen → handled internally by App (fullscreen grid terminal)
// (default)   → main App
const params = new URLSearchParams(window.location.search)
const mode = params.get('mode')

let root: React.ReactElement

if (mode === 'loop') {
    // the feedback widget there too (4e4103ff — reports about the Loop window had to be sent from the main one);
    // the main window alone tells main whether the widget is on, so this one does not report it
    root = <><LoopDashboard /><FeedbackGate reportsMode={false} /></>
} else if (mode === 'plugin') {
    root = <PluginWindow pluginId={params.get('plugin') ?? ''} title={params.get('title') ?? 'Plugin'} />
} else {
    // Default: main App (also handles ?mode=fullscreen internally)
    root = <App />
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
        {root}
    </React.StrictMode>
)
