import { defineConfig } from '@playwright/test';

// L'application construite (npm run build) est servie par vite preview ; Chromium vient de
// PLAYWRIGHT_BROWSERS_PATH (pas de playwright install).
export default defineConfig({
  testDir: 'e2e',
  use: { baseURL: 'http://localhost:4173', serviceWorkers: 'block', trace: 'off' },
  webServer: { command: 'npx vite preview --port 4173 --strictPort', url: 'http://localhost:4173', reuseExistingServer: true },
});
