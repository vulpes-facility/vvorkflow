import { useSyncExternalStore } from 'react'

/** The two color schemes of the design tokens. */
export type ColorScheme = 'light' | 'dark'

/** The app can follow the system or keep a specific color scheme. */
export type ColorTheme = 'system' | ColorScheme

export function resolveColorScheme(theme: ColorTheme, system: ColorScheme) {
  return theme === 'system' ? system : theme
}

const query = '(prefers-color-scheme: dark)'

function subscribe(onChange: () => void) {
  const media = window.matchMedia(query)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

/** Reads the color scheme of the operating system now. */
export function systemColorScheme(): ColorScheme {
  return window.matchMedia(query).matches ? 'dark' : 'light'
}

/**
 * Follows the color scheme of the operating system.
 *
 * @returns The current scheme. The component renders again when the system scheme changes.
 */
export function useSystemColorScheme(): ColorScheme {
  return useSyncExternalStore(subscribe, systemColorScheme, () => 'dark')
}

/**
 * Applies a color scheme to the document: the `dark` class selects the dark tokens.
 */
export function applyColorScheme(root: HTMLElement, scheme: ColorScheme) {
  root.classList.toggle('dark', scheme === 'dark')
}

function subscribeToPage(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributeFilter: ['class'] })
  return () => observer.disconnect()
}

/**
 * Follows the color scheme of the page ({@link applyColorScheme}), which can
 * be another one than the scheme of the operating system.
 */
export function usePageColorScheme(): ColorScheme {
  return useSyncExternalStore(subscribeToPage, () =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light',
  )
}
