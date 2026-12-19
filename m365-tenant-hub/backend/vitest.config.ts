import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: { CLIENT_ID: 'test-client', DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://test:test@localhost:5432/test' },
  },
});
