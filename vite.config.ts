import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  test: { environment: 'jsdom' },
} as Parameters<typeof defineConfig>[0]);
