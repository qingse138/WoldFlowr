import react from '@vitejs/plugin-react';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { loadEnv } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';
import { normalizeBasePath } from './config/vite-base.js';
import { wordFlowPwa } from './config/pwa.js';

export default defineConfig(async ({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const base = normalizeBasePath(env.VITE_BASE_PATH);
  const { version } = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
  const localBuild = command === 'build' ? `local-${randomUUID().slice(0, 8)}` : 'dev';
  const release = { version: String(version), build: env.VITE_BUILD_ID?.trim() || localBuild };

  return {
    base,
    define: { __WORDFLOW_RELEASE__: JSON.stringify(release) },
    plugins: [react(), wordFlowPwa(base)],
    test: {
      environment: 'node',
      setupFiles: ['fake-indexeddb/auto'],
      exclude: [...configDefaults.exclude, 'e2e/**'],
    },
  };
});
