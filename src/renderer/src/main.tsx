import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './assets/index.css'
import './design/tokens.css'

// The main App, which also handles ?mode=fullscreen (the grid window) itself. The Loop Dashboard is a tab of the
// main window since fb-1204 6a5d4ff2 — there is no `?mode=loop` window any more.
ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
        <App />
    </React.StrictMode>
)
