import { createRoot } from 'react-dom/client'
import { App } from './App'
import { MobileClient } from './client'
import './styles.css'

createRoot(document.getElementById('root')!).render(<App client={new MobileClient()} />)
