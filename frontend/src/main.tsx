import '@fontsource/open-sans/cyrillic-300.css'
import '@fontsource/open-sans/latin-300.css'
import '@fontsource/open-sans/cyrillic-400.css'
import '@fontsource/open-sans/latin-400.css'
import '@fontsource/open-sans/cyrillic-600.css'
import '@fontsource/open-sans/latin-600.css'
import '@fontsource/open-sans/cyrillic-700.css'
import '@fontsource/open-sans/latin-700.css'
import '@fontsource/jetbrains-mono/cyrillic-400.css'
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/cyrillic-600.css'
import '@fontsource/jetbrains-mono/latin-600.css'
import './styles/global.css'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { ApiError } from './api/client'
import { App } from './App'
import { ToastProvider } from './components'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // 4xx (нет данных, нет прав) повторять бессмысленно — только сеть и 5xx, не более 2 раз.
      retry: (count, error) =>
        !(error instanceof ApiError && error.status < 500) && count < 2,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
)
