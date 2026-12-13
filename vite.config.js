import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Multi-page static site; relative base so dist/ works from any folder on a static host.
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, 'index.html'),
        sandbox: resolve(import.meta.dirname, 'sandbox.html'),
        learn: resolve(import.meta.dirname, 'learn.html'),
        about: resolve(import.meta.dirname, 'about.html'),
        credits: resolve(import.meta.dirname, 'credits.html'),
      },
    },
  },
  worker: { format: 'es' },
});
