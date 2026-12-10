import type { BrowserSource } from '@/pages/workbench'
import {
  closePage,
  navigatePage,
  onPageNavigated,
  openPage,
  placePage,
  stepPage,
} from '@/shared/api'

/** The pages of the browser tabs: child webviews of the window, from the app core. */
export const browserPages: BrowserSource = {
  open: openPage,
  place: placePage,
  navigate: navigatePage,
  history: stepPage,
  close: closePage,
  subscribe: onPageNavigated,
}
