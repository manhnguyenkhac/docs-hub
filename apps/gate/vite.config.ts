// Builds the page script src/client/sync.ts into one classic IIFE: dist/client/sync.js (docs/ARCHITECTURE.md §4.6).
// prepare-site (T3.1) copies it to /__hub/sync.js of pages with `sync: true`.
import path from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
    copyPublicDir: false,
    sourcemap: false,
    lib: {
      entry: path.resolve(import.meta.dirname, 'src/client/sync.ts'),
      // Required for the iife format; the entry has no exports, so no global is created.
      name: 'docsHubSync',
      formats: ['iife'],
      fileName: () => 'sync.js',
    },
  },
})
