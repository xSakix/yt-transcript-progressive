import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Default environment: node (for worker-side unit tests)
    // Individual test files override with @vitest-environment jsdom
    environment: 'node',
    globals: false,
    include: ['test/**/*.test.js'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js', 'public/*.js'],
      exclude: ['public/sw.js'],
    },
  },
});
