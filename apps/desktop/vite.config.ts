/// <reference types="vitest/config" />
import { fileURLToPath, URL } from 'node:url'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
// https://v2.tauri.app/start/frontend/vite/
export default defineConfig(({ mode }) => ({
  plugins: [
    mode === 'android' && {
      name: 'android-entry',
      transformIndexHtml: {
        order: 'pre',
        handler: (html) =>
          html.replace('/src/app/main.tsx', '/src/app/android.tsx'),
      },
    },
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  // Keep the Rust errors of `tauri dev` on the screen.
  clearScreen: false,
  server: {
    host: 'localhost',
    port: 5173,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    // The desktop app loads its bundle from disk, not over a network, so the
    // default web limit of 500 kB does not apply.
    chunkSizeWarningLimit: 2000,
  },
  test: {
    // The Playwright specs in `e2e/` run with `pnpm screens`, not with Vitest.
    include: ['tests/**/*.test.ts', 'src/**/*.test.{ts,tsx}'],
  },
}))
