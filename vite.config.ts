import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';
import { normalizeBasePath } from './config/vite-base.js';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_BASE_PATH');

  return {
    base: normalizeBasePath(env.VITE_BASE_PATH),
    plugins: [react()],
    test: {
      environment: 'node',
      setupFiles: ['fake-indexeddb/auto'],
      exclude: [...configDefaults.exclude, 'e2e/**'],
    },
  };
});
