import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    lib: {
      entry: fileURLToPath(new URL('./consolidation-harness.ts', import.meta.url)),
      name: 'WordFlowConsolidationBrowserTest', formats: ['iife'], fileName: () => 'consolidation.js',
    },
  },
});
