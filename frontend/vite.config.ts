/// <reference types="vitest/config" />
import { defineConfig, type Logger, type Plugin, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';

// Everything goes through one origin in dev so the browser never needs CORS (see contract/auth.md 5.6):
// readable 500 bodies, no preflights, WebSocket upgrades proxied on /ws.
// The default is the port the README starts the backend on; set BACKEND_URL when it runs elsewhere.
const backend = process.env.BACKEND_URL ?? 'http://127.0.0.1:8001';
const wsBackend = backend.replace(/^http/, 'ws');

/** What the Customer Service backend answers on GET /health ({"status":"ok","service":"cs-platform"}). */
const BACKEND_SERVICE = 'cs-platform';

/** Why the proxy target is not the Customer Service backend, or null when it is. */
async function backendProblem(): Promise<string | null> {
  let res: Response;
  try {
    res = await fetch(`${backend}/health`, { signal: AbortSignal.timeout(5000) });
  } catch (error) {
    const cause = error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error);
    return `nothing answered at ${backend}/health (${cause})`;
  }
  let service: unknown;
  try {
    service = ((await res.json()) as { service?: unknown } | null)?.service;
  } catch {
    service = undefined;
  }
  if (!res.ok) return `${backend}/health answered HTTP ${res.status}`;
  if (service === BACKEND_SERVICE) return null;
  return typeof service === 'string'
    ? `${backend} is "${service}", not the Customer Service backend`
    : `${backend}/health did not identify itself as the Customer Service backend (expected "service": "${BACKEND_SERVICE}")`;
}

function warnLoudly(logger: Logger, problem: string): void {
  const rule = '!'.repeat(96);
  logger.warn(
    [
      '',
      rule,
      `  BACKEND CHECK FAILED: ${problem}.`,
      '  Every /api, /ws, /health and /ready request is proxied there, so sign-in fails and the chat gets no',
      '  AI replies. Start the backend, or point the proxy at the port it runs on, then restart Vite:',
      '    bash/zsh:    BACKEND_URL=http://127.0.0.1:8001 pnpm dev',
      '    PowerShell:  $env:BACKEND_URL="http://127.0.0.1:8001"; pnpm dev',
      '  (Checked once when this server started.)',
      rule,
      '',
    ].join('\n'),
  );
}

/**
 * Dev and preview servers ask the proxy target who it is once, right after they start listening. Another app on
 * the backend's port (or no backend at all) otherwise only shows up as failed logins and a chat without replies.
 * Skipped under Vitest, which starts a Vite server of its own.
 */
function backendIdentityCheck(): Plugin {
  const watch = (httpServer: ViteDevServer['httpServer'], logger: Logger) => {
    if (!httpServer || process.env.VITEST) return;
    httpServer.once('listening', () => {
      void backendProblem().then((problem) => {
        if (problem) warnLoudly(logger, problem);
        else logger.info(`  backend check: ${backend} is the Customer Service backend`, { timestamp: true });
      });
    });
  };
  return {
    name: 'cs-backend-identity-check',
    configureServer(server) {
      watch(server.httpServer, server.config.logger);
    },
    configurePreviewServer(server) {
      watch(server.httpServer, server.config.logger);
    },
  };
}

export default defineConfig({
  plugins: [react(), backendIdentityCheck()],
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
