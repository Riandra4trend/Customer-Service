/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Everything goes through one origin in dev so the browser never needs CORS (see contract/auth.md 5.6):
// readable 500 bodies, no preflights, WebSocket upgrades proxied on /ws.
const backend = process.env.BACKEND_URL ?? 'http://localhost:8000';
const wsBackend = backend.replace(/^http/, 'ws');

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: backend, changeOrigin: true },
      '/health': { target: backend, changeOrigin: true },
      '/ready': { target: backend, changeOrigin: true },
      '/ws': { target: wsBackend, ws: true, changeOrigin: true },
    },
  },
  preview: { port: 4173 },
  css: {
    modules: { localsConvention: 'camelCaseOnly' },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: { modules: { classNameStrategy: 'non-scoped' } },
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
  },
});
