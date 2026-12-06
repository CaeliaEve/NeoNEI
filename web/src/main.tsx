import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles/tokens.css'
import './styles/nei-chrome.css'
import './styles/layout.css'
import './flow/flow.css'

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
