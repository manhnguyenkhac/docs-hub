import path from 'node:path'
import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

/**
 * Builds src/sw.ts (D-25) and lists the built files in it. The manifest is public/manifest.webmanifest and main.tsx
 * registers the worker, so the plugin does nothing else. The Cloudflare plugin builds the Worker and the SPA as two
 * Vite environments with their own folders; only the SPA's has a service worker.
 */
const serviceWorker = VitePWA({
  strategies: 'injectManifest',
  srcDir: 'src',
  filename: 'sw.ts',
  outDir: 'dist/client',
  manifest: false,
  injectRegister: false,
  // No .woff: every browser with service workers reads .woff2.
  injectManifest: { globPatterns: ['index.html', 'favicon.svg', 'assets/*.{js,css,woff2}'] },
}).map((plugin) => ({
  ...plugin,
  applyToEnvironment: (environment: { name: string }) => environment.name === 'client',
}))

// https://vite.dev/config/
export default defineConfig({
  // The router plugin must run before the React plugin.
  plugins: [
    tanstackRouter({ target: 'react', autoCodeSplitting: true }),
    react(),
    tailwindcss(),
    cloudflare(),
    serviceWorker,
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  // Only a Web Worker imports these. The dev server would find them late and reload the page in the middle of a comparison.
  optimizeDeps: { include: ['diff', 'diff2html'] },
})
