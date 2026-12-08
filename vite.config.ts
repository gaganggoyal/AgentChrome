import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Builds the extension pages (side panel, options). The service worker and content
// scripts are bundled by esbuild in scripts/build.mjs.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome125',
    sourcemap: true,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: { sidepanel: 'sidepanel.html', options: 'options.html' },
    },
  },
});
