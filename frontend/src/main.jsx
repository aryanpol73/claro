import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { AuthGate } from './components/AuthGate'
import { registerServiceWorker } from './registerServiceWorker'

registerServiceWorker()

// Apply the saved theme before the first paint, so the sign-in screen matches it too.
document.documentElement.setAttribute('data-theme', localStorage.getItem('claro_theme') || 'light')

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AuthGate>{(user) => <App user={user} />}</AuthGate>
  </StrictMode>,
)
