import './styles/index.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  applyColorScheme,
  resolveColorScheme,
  systemColorScheme,
} from '@/shared/lib'
import { AndroidApp, androidSettings } from '@/pages/android'

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root element')
const syncTheme = () => {
  const { colorTheme } = androidSettings.snapshot()
  applyColorScheme(
    document.documentElement,
    resolveColorScheme(colorTheme, systemColorScheme()),
  )
}
syncTheme()
androidSettings.subscribe(syncTheme)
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
