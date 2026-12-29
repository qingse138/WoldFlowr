import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  testMatch: ['pwa.spec.ts', 'pwa-audit.spec.ts', 'pwa-worker-restart.spec.ts', 'v4-migration-7906c4a.spec.ts', 'backup.spec.ts', 'consolidation*.spec.ts', 'spelling*.spec.ts', 'spelling-state-reset.spec.ts', 'session-abandon-ui.spec.ts', 'statistics.spec.ts', 'recall-pronunciation.spec.ts', 'phase4-integration.spec.ts', 'phase5-ui.spec.ts', 'custom-word-save.spec.ts', 'wordbook-refinement.spec.ts', 'home-plan-refinement.spec.ts', 'study-experience-refinement.spec.ts', 'search-word-detail-refinement.spec.ts', 'settings-data-management-refinement.spec.ts', 'independent-data-export.spec.ts', 'word-note-conflict.spec.ts', 'study-readonly-interfaces.spec.ts', 'import-draft-recovery.spec.ts'],
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'pwa-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'pwa-webkit', use: { ...devices['iPhone 13'], deviceScaleFactor: 2 } },
  ],
});
