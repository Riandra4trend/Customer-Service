/**
 * Where the e2e suites find the app and the backend (shared by playwright.config.ts and global-setup.ts).
 *
 *   BACKEND_URL   the backend the web server proxies to (default: the README's port 8001)
 *   E2E_BASE_URL  the web server (default http://localhost:5173: Vite binds `localhost` to ::1 or 127.0.0.1
 *                 depending on the machine, and both the browser and Node try both addresses)
 */
export const BACKEND_URL = process.env.BACKEND_URL ?? 'http://127.0.0.1:8001';
export const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';

/** What the Customer Service backend answers on GET /health (vite.config.ts checks the same identity). */
export const BACKEND_SERVICE = 'cs-platform';
