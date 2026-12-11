import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/shared/ErrorBoundary'
import { I18nProvider } from './i18n/I18nProvider'
import { loadLocaleDictionary } from './i18n/translations'
import { ConfirmProvider } from './components/shared/ConfirmDialog'
import { ToastProvider } from './components/shared/ToastViewport'
import { OperationStatusProvider } from './components/shared/OperationStatusCenter'

const mountApp = () => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary name="Root">
        <I18nProvider>
          <ConfirmProvider>
            <OperationStatusProvider>
              <ToastProvider>
                <ErrorBoundary name="App">
                  <App />
                </ErrorBoundary>
              </ToastProvider>
            </OperationStatusProvider>
          </ConfirmProvider>
        </I18nProvider>
      </ErrorBoundary>
    </StrictMode>,
  )
}

let initialLocale: string | null = null
try {
  initialLocale = window.localStorage.getItem('universal-extractor-locale')
} catch {
  initialLocale = null
}

if (initialLocale === 'en') {
  void loadLocaleDictionary('en').catch(() => undefined).finally(mountApp)
} else {
  mountApp()
}
