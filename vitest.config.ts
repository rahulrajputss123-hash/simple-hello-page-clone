import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    pool: 'forks', // Use forks instead of threads to inherit env vars
    testTimeout: 10000,
    hookTimeout: 10000,
    teardownTimeout: 10000,
    // Unit tests only: src/**/*.test.ts and explicit unit tests in tests/
    include: [
      'src/**/*.test.ts',
      'tests/offer-adapters.test.ts',
      'tests/feed-adapters.test.ts',
      'tests/torox-postback.test.ts',
      'tests/postback-complete.test.ts',
      'tests/quest-postback-money-safety.test.ts',
      'tests/offerwall-signature.test.ts',
      'tests/theoremreach-signing.test.ts',
      'tests/questsmanager-validation.test.ts',
      'tests/gemiad-validate-config.test.ts',
      'tests/torox-adapter-no-context.test.ts',
      'tests/quest-network-postback-fixtures.test.ts',
      'tests/feed-quest-production-fixes.test.ts',
      'tests/quest-server-fn-fixes.test.ts',
      'tests/feed-auth-errors.test.ts',
      'tests/quest-token-isolation.test.ts',
      'tests/feed-quest-context-fix.test.ts',
      'tests/feed-quest-persistence.test.ts',
      'tests/quest-network-adswedmedia.test.ts',
      'tests/marketplace/razorpay.server.test.ts',
      'tests/checkin-profile-race.test.ts',
      'tests/marketplace-proof-mode.test.ts',
      'tests/server-timing.test.ts',
      'tests/task-referral-system.test.ts',
      'tests/cpalead-adapter.test.ts',
      'tests/cpalead-postback.test.ts',
      'tests/cpalead-click-url.test.ts',
      'tests/offer-task-picker.test.ts',
      'tests/survey-task-postback-credit.test.ts',
      'tests/network-quest-provider-limit.test.ts',
      'tests/sdk-reversal.test.ts',
      'tests/rapidoreach.test.ts',
      'tests/playtime.test.ts',
      'tests/rapidoreach-surveys.test.ts',
      'tests/rapidoreach-diagnose.test.ts',
      'tests/plain-text.test.ts',
      'tests/survey-quest-count.test.ts',
      'tests/quest-wall-open-mode.test.ts',
      'tests/manual-steps.test.ts',
      'tests/viewer-geo.test.ts',
      'tests/timewall-surveys.test.ts',
      'tests/gone-offers.test.ts',
      'tests/blog.test.ts',
      'tests/rapidoreach-fetch-log.test.ts',
      'tests/refresh-diff.test.ts',
      'tests/recompress-assets.test.ts',
      'tests/provider-rate-limits.test.ts',
      'tests/offer-task-preview.test.ts',
      'tests/admin-settings-guard.test.ts',
      'tests/server-import-exports.test.ts',
      'tests/section-ranking.test.ts',
      'tests/offer-link.test.ts',
      'tests/offerwall-home-cards.test.ts',
      'tests/home-sections-personalize.test.ts',
      'tests/withdrawal-balance-warning.test.ts',
    ],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.{idea,git,cache,output,temp}/**',
      '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build}.config.*',
      'src/lib/marketplace/pricing.test.ts', // Not a proper test suite (console-based script)
      '**/*.spec.ts', // Playwright E2E tests
      'tests/*-real-test.test.ts', // Live API tests
      'tests/*-e2e.test.ts', // E2E tests
      'tests/bitcotasks-new-bearer.test.ts', // Live API test
      'tests/network-quest-unique-provider.test.ts', // Live API test
      'verify-network-progress.test.ts', // Live E2E test
      'tests/cpalead-real-api.test.ts', // Live API test - no network calls in tests
    ],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
