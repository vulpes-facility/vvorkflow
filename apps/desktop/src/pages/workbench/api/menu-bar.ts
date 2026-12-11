import { onMenuCommand, setMenus } from '@/shared/api'
import type { MenuBarSource } from '../model/menus'

/** The menu bar of macOS, which the app core builds from the menus. */
export const systemMenuBar: MenuBarSource = {
  set: (menus) => void setMenus(menus).catch(() => {}),
  subscribe: onMenuCommand,
}
