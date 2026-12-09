import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { VitePWA, type VitePluginPWAAPI } from 'vite-plugin-pwa';

export function wordFlowPwa(base: string) {
  let outputDirectory: string;
  const resolveOutput: Plugin = {
    name: 'wordflow-pwa-output',
    configResolved(config) {
      outputDirectory = resolve(config.root, config.build.outDir);
    },
  };
  const plugins = VitePWA({
    strategies: 'injectManifest',
    srcDir: 'src/pwa',
    filename: 'sw.ts',
    base,
    scope: base,
    registerType: 'prompt',
    injectRegister: false,
    manifest: {
      id: base,
      start_url: base,
      scope: base,
      name: 'WordFlow',
      short_name: 'WordFlow',
      lang: 'zh-CN',
      display: 'standalone',
      background_color: '#f2f6f6',
      theme_color: '#f2f6f6',
      icons: [
        { src: 'icons/wordflow-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: 'icons/wordflow-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
      ],
    },
    injectManifest: {
      rollupFormat: 'iife',
      // Dictionary data keeps its own network and IndexedDB lifecycle.
      globPatterns: ['index.html', 'assets/**/*.{js,css}', 'icons/*.png'],
      manifestTransforms: [async (entries) => ({
        warnings: [],
        manifest: await Promise.all(entries.map(async (entry) => {
          const bytes = await readFile(join(outputDirectory, entry.url));
          return { ...entry, integrity: `sha256-${createHash('sha256').update(bytes).digest('base64')}` };
        })),
      })],
    },
    // The plugin adds the web manifest separately.
    includeManifestIcons: false,
  });
  const api = plugins.find((plugin) => plugin.name === 'vite-plugin-pwa')?.api as VitePluginPWAAPI | undefined;
  const hashManifest: Plugin = {
    name: 'wordflow-pwa-manifest-integrity',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const manifest = bundle['manifest.webmanifest'];
        if (manifest?.type !== 'asset' || !api) throw new Error('Missing generated PWA manifest');
        const integrity = `sha256-${createHash('sha256').update(manifest.source).digest('base64')}`;
        api.extendManifestEntries((entries) => {
          if (!entries.some((entry) => typeof entry !== 'string' && entry.url === manifest.fileName)) {
            throw new Error('Missing web manifest precache entry');
          }
          return entries.map((entry) =>
            typeof entry !== 'string' && entry.url === manifest.fileName ? { ...entry, integrity } : entry,
          );
        });
      },
    },
  };
  return [resolveOutput, ...plugins, hashManifest];
}
