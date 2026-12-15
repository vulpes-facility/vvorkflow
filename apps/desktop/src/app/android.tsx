import './styles/index.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { applyColorScheme, systemColorScheme } from '@/shared/lib'
import { AndroidApp } from '@/pages/android'

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root element')
const syncTheme = () =>
  applyColorScheme(document.documentElement, systemColorScheme())
syncTheme()
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncTheme)
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
})
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <AndroidApp />
    </QueryClientProvider>
  </StrictMode>,
)
