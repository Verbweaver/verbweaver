import './setupEnv'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, HashRouter } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import { isElectron } from '@verbweaver/shared'
import App from './App'
// React Flow 12 no longer injects its styles; load them before ours so our overrides win.
import '@xyflow/react/dist/style.css'
import './styles/index.css'
import './index.css'

// Clear localStorage for desktop users to prevent auth conflicts
if (isElectron()) {
  localStorage.removeItem('auth-storage');
  console.log('Cleared localStorage for desktop app');
}

const Router = isElectron() ? HashRouter : BrowserRouter;

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Router>
      <App />
      <Toaster
        position="bottom-right"
        toastOptions={{
          duration: 4000,
          style: {
            background: '#333',
            color: '#fff',
          },
        }}
      />
    </Router>
  </React.StrictMode>,
) 