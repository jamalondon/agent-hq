/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Dev: the hub runs on :3000 (apps/hub, COOKIE_SECURE=false, ALLOWED_ORIGINS=http://localhost:5173).
// Prod: the hub serves dist/ on the same origin, so no proxy and no CORS.
const HUB = process.env.HUB_URL ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Use the shared TS sources directly (no need to build packages/shared first).
    alias: { '@agent-hq/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)) },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: HUB },
      '/ws': { target: HUB, ws: true },
    },
  },
  build: {
    // Phaser is ~1.2 MB on its own; it is lazy-loaded in its own chunk.
    chunkSizeWarningLimit: 1600,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
  },
});
