import { join } from 'node:path';
import type { TestInfo } from '@playwright/test';

export function screenshotPath(testInfo: TestInfo, filename: string): string {
  if (process.env.UPDATE_SCREENSHOTS === '1') {
    return join(process.cwd(), 'docs', 'screenshots', 'phase1-ui', filename);
  }
  return testInfo.outputPath('screenshots', filename);
}

export function phase2ScreenshotPath(testInfo: TestInfo, filename: string): string {
  if (process.env.UPDATE_SCREENSHOTS === '1') {
    return join(process.cwd(), 'docs', 'screenshots', 'phase2-ui', filename);
  }
  return testInfo.outputPath('screenshots', filename);
}
