import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    lib: {
      entry: fileURLToPath(new URL('./spelling-harness.ts', import.meta.url)),
      name: 'WordFlowSpellingBrowserTest', formats: ['iife'], fileName: () => 'spelling.js',
    },
  },
});
