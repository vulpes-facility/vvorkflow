/// <reference types="vitest/config" />
import { createRequire } from 'node:module'
import { fileURLToPath, URL } from 'node:url'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import { webNotices } from './scripts/notices.ts'
import { workerPolicy } from './scripts/worker-policy.ts'
import { officeWorkers } from './scripts/office-workers.ts'

// The third-party notices of a build of the app (scripts/notices.ts).
const notices = webNotices()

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
    notices.page,
    workerPolicy,
    mode !== 'android' && officeWorkers(),
  ],
  // The block worker loads each library in a file of its own.
  worker: { format: 'es', plugins: () => [notices.worker] },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // The Markdown parser runs in a worker, which has no DOM: take the
      // decoder of character references that needs none, and not the one of
      // the `browser` condition, which reads them with `document`.
      'decode-named-character-reference': createRequire(
        import.meta.url,
      ).resolve('decode-named-character-reference'),
    },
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
