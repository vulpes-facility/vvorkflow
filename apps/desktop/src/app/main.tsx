import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/index.css'
import { applyColorScheme, systemColorScheme } from '@/shared/lib'
import {
  baseStatus,
  isTauri,
  readBootstrap,
  rememberLayout,
} from '@/shared/api'
import { useLayout } from '@/pages/workbench'
import { App } from './App'
import { seedDesktop } from './bootstrap'
import { windowFocusListener } from './window-focus'

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root element')

// Select the theme before the first render, so that no element starts in the
// other theme and then fades to this one.
applyColorScheme(document.documentElement, systemColorScheme())

// The engine answers on this machine: a failed request does not get better
// with a second try.
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
})
focusManager.setEventListener(windowFocusListener(window))

async function mount(element: HTMLElement) {
  if (isTauri()) {
    await seedDesktop(
      queryClient,
      document.documentElement,
      readBootstrap,
      baseStatus,
      useLayout,
    )
    useLayout.subscribe(({ view, sideBarOpen }, previous) => {
      if (previous.view !== view || previous.sideBarOpen !== sideBarOpen)
        void rememberLayout({ view, sideBarOpen }).catch(() => undefined)
    })
  }
  createRoot(element).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  )
}

void mount(root)
